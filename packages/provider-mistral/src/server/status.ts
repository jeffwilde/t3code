import {
  type ModelCapabilities,
  ProviderDriverKind,
  type ServerProviderAuth,
  type ServerProviderModel,
  type ServerProviderUsageLimits,
} from "@t3tools/contracts";
import {
  makeUnavailableUsageLimits,
  makeUsageLimits,
} from "@t3tools/provider-core/server/usageLimits";
import {
  AUTH_PROBE_TIMEOUT_MS,
  buildServerProvider,
  isCommandMissingCause,
  parseCliVersionResult,
  type ProviderProbeResult,
  providerModelsFromSettings,
  providerProbeEnvironment,
  resolveProviderProbeTimeoutMs,
  type ServerProviderDraft,
  spawnAndCollect,
} from "@t3tools/provider-core/server/snapshotProbe";
import type { MistralSettings } from "../settings.ts";
import { createModelCapabilities } from "@t3tools/shared/model";
import { resolveSpawnCommand } from "@t3tools/shared/shell";
import type * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Result from "effect/Result";
import * as HttpClient from "effect/http/HttpClient";
import { ChildProcess, type ChildProcessSpawner } from "effect/process";

import { readMistralAccount } from "./account.ts";
import {
  mistralBudgetsToWindows,
  mistralModelsFromCatalog,
  mistralSubscriptionSummary,
} from "./billing.ts";
import { mistralHarnessBinding } from "./harness.ts";
import { withMistralRoutes } from "./routes.ts";
import { classifyVibeCredential } from "./vibeAuthContract.ts";
import { probeVibeAuthStatus, type VibeAuthProbeResult } from "./vibeAuthProbe.ts";
import { readVibeKey } from "./vibeKeyStore.ts";
import { productName } from "@t3tools/shared/otelEnvironment";

const MISTRAL_DRIVER_KIND = ProviderDriverKind.make("mistral");
const MISTRAL_DEFAULT_MODEL_SLUG = "default";
const EMPTY_CAPABILITIES: ModelCapabilities = createModelCapabilities({ optionDescriptors: [] });
const VIBE_BUILT_IN_MODELS: ReadonlyArray<ServerProviderModel> = [
  {
    slug: MISTRAL_DEFAULT_MODEL_SLUG,
    name: "Vibe default",
    isCustom: false,
    isDefault: true,
    capabilities: EMPTY_CAPABILITIES,
  },
];

export const VIBE_SPEND_STATUS =
  "This connection runs Mistral Vibe. Threads on the Vibe route spend the Vibe & Studio subscription; threads on the API route spend the API allowance.";
export const API_SPEND_STATUS =
  "This connection spends the API allowance. A third-party harness spends this pool. It does not start vibe-acp.";
export const VIBE_API_KEY_READ =
  "The Mistral AI Studio API key read the allowance rows. Vibe receives it only on the API route.";
export const NO_STUDIO_KEY =
  "No Mistral AI Studio API key is set up for this connection, so the API allowance is not shown.";
export const VIBE_SIGN_IN_FOR_USAGE = "Sign in to Mistral Vibe to show its included usage.";

/** An unset home must not fall through to this process's own home directory. */
const MISSING_LIMITS_HOME = "/var/empty/t3-no-home";

function limitsHome(environment: NodeJS.ProcessEnv, homeDirectory: string | undefined): string {
  const explicit = homeDirectory?.trim();
  if (explicit) return explicit;
  const fromEnv = environment.HOME?.trim();
  return fromEnv ? fromEnv : MISSING_LIMITS_HOME;
}

const presentation = {
  displayName: "Mistral",
  showInteractionModeToggle: false,
  supportedRuntimeModes: ["approval-required"],
} as const;

function snapshot(
  settings: MistralSettings,
  checkedAt: string,
  probe: ProviderProbeResult,
  models: ReadonlyArray<ServerProviderModel>,
) {
  const draft = buildServerProvider({
    driver: MISTRAL_DRIVER_KIND,
    presentation,
    enabled: settings.enabled,
    checkedAt,
    models: providerModelsFromSettings(models, settings.customModels, EMPTY_CAPABILITIES),
    probe,
  });
  // Both connections sign in here: Vibe through Studio, and the Studio key for the API route.
  return settings.enabled
    ? { ...draft, setup: { canAuthenticate: true, canInstall: false } }
    : draft;
}

export const buildInitialMistralProviderSnapshot = Effect.fn(
  "MistralProvider.buildInitialMistralProviderSnapshot",
)(function* (settings: MistralSettings): Effect.fn.Return<ServerProviderDraft> {
  const now = yield* DateTime.now;
  return snapshot(
    settings,
    DateTime.formatIso(now),
    {
      installed: settings.enabled,
      version: null,
      status: "warning",
      auth: { status: "unknown" },
      message: settings.enabled
        ? "Checking Mistral..."
        : `Mistral is disabled in ${productName} settings.`,
    },
    settings.allowance === "api" ? [] : VIBE_BUILT_IN_MODELS,
  );
});

function harnessModelIds(models: ReadonlyArray<ServerProviderModel>): ReadonlyArray<string> {
  return mistralHarnessBinding(
    models
      .filter((model) => model.slug !== MISTRAL_DEFAULT_MODEL_SLUG)
      .map((model) => ({ id: model.slug, name: model.name })),
  ).models.map((model) => `mistral/${model.id}`);
}

function limitsFromAccount(
  checkedAt: string,
  budget: unknown,
  apiModelIds: ReadonlyArray<string>,
): ServerProviderUsageLimits {
  const windows = mistralBudgetsToWindows(budget, { apiModelIds });
  return windows.length === 0
    ? makeUnavailableUsageLimits({
        checkedAt,
        reason: "probeFailed",
        message: "Mistral did not return a Vibe or API allowance.",
      })
    : makeUsageLimits({ checkedAt, windows });
}

function statusMessage(
  allowance: MistralSettings["allowance"],
  planName: string | undefined,
  payg: boolean,
): string {
  const parts = [allowance === "api" ? API_SPEND_STATUS : VIBE_SPEND_STATUS];
  if (planName) parts.push(`Plan: ${planName}.`);
  if (payg) {
    parts.push(
      "Pay-as-you-go is enabled. The account endpoint did not return a pay-as-you-go balance.",
    );
  }
  return parts.join(" ");
}

const runVersion = Effect.fn("MistralProvider.runVersion")(function* (
  settings: MistralSettings,
  environment: NodeJS.ProcessEnv,
) {
  const command = settings.binaryPath || "vibe-acp";
  const spawnCommand = yield* resolveSpawnCommand(command, ["--version"], { env: environment });
  return yield* spawnAndCollect(
    command,
    ChildProcess.make(spawnCommand.command, spawnCommand.args, {
      env: environment,
      shell: spawnCommand.shell,
    }),
  );
});

export const checkMistralProviderStatus = Effect.fn("checkMistralProviderStatus")(function* (
  settings: MistralSettings,
  environment: NodeJS.ProcessEnv,
  /** The Mistral AI Studio API key: the instance environment's, else the one signed in here. */
  studioKey?: string,
  /** Host home used to find the Vibe sign-in. Tests pass a directory that is not the user's. */
  homeDirectory?: string,
) {
  const draft = yield* checkStatus(settings, environment, studioKey, homeDirectory);
  const usageLimits = withMistralRoutes(draft.usageLimits, {
    allowance: settings.allowance,
    vibeSignedIn: settings.allowance === "vibe" && draft.auth.status === "authenticated",
    studioKey: Boolean(studioKey?.trim()),
  });
  return usageLimits === undefined ? draft : { ...draft, usageLimits };
});

const checkStatus = Effect.fn("MistralProvider.checkStatus")(function* (
  settings: MistralSettings,
  environment: NodeJS.ProcessEnv,
  /** The Mistral AI Studio API key: the instance environment's, else the one signed in here. */
  studioKey?: string,
  homeDirectory?: string,
): Effect.fn.Return<
  ServerProviderDraft,
  never,
  | ChildProcessSpawner.ChildProcessSpawner
  | SecureRandom.SecureRandom
  | HttpClient.HttpClient
  | FileSystem.FileSystem
  | Path.Path
> {
  const checkedAt = DateTime.formatIso(yield* DateTime.now);
  if (!settings.enabled) {
    return snapshot(
      settings,
      checkedAt,
      {
        installed: false,
        version: null,
        status: "warning",
        auth: { status: "unknown" },
        message: `Mistral is disabled in ${productName} settings.`,
      },
      settings.allowance === "api" ? [] : VIBE_BUILT_IN_MODELS,
    );
  }

  const key = studioKey?.trim() || undefined;
  if (settings.allowance === "api") {
    return yield* apiSnapshot(settings, checkedAt, key);
  }
  return yield* vibeSnapshot(settings, environment, checkedAt, key, homeDirectory);
});

const apiSnapshot = Effect.fn("MistralProvider.apiSnapshot")(function* (
  settings: MistralSettings,
  checkedAt: string,
  key: string | undefined,
) {
  if (!key) {
    return snapshot(
      settings,
      checkedAt,
      {
        installed: false,
        version: null,
        status: "error",
        auth: { status: "unauthenticated" },
        message: `${API_SPEND_STATUS} ${NO_STUDIO_KEY}`,
      },
      [],
    );
  }
  return yield* accountSnapshot(settings, checkedAt, key, true, null);
});

const vibeSnapshot = Effect.fn("MistralProvider.vibeSnapshot")(function* (
  settings: MistralSettings,
  environment: NodeJS.ProcessEnv,
  checkedAt: string,
  key: string | undefined,
  homeDirectory: string | undefined,
) {
  const probeEnvironment = providerProbeEnvironment(environment);
  const versionResult = yield* runVersion(settings, probeEnvironment).pipe(
    Effect.timeoutOption(resolveProviderProbeTimeoutMs("mistral", 10_000, environment)),
    Effect.result,
  );
  if (Result.isFailure(versionResult) || Option.isNone(versionResult.success)) {
    const missing = Result.isFailure(versionResult) && isCommandMissingCause(versionResult.failure);
    return snapshot(
      settings,
      checkedAt,
      {
        installed: !missing,
        version: null,
        status: "error",
        auth: { status: "unknown" },
        message: missing
          ? "Mistral Vibe (`vibe-acp`) is not installed on this host."
          : "Mistral Vibe did not report its version on this host.",
      },
      VIBE_BUILT_IN_MODELS,
    );
  }
  const versionOutput = versionResult.success.value;
  const version = parseCliVersionResult(versionOutput);
  if (versionOutput.code !== 0) {
    return snapshot(
      settings,
      checkedAt,
      {
        installed: true,
        version,
        status: "error",
        auth: { status: "unknown" },
        message: "Mistral Vibe is installed on this host but did not start.",
      },
      VIBE_BUILT_IN_MODELS,
    );
  }
  const authProbe = yield* probeVibeAuthStatus(settings.binaryPath || "vibe-acp", probeEnvironment);
  const subscription = vibeAuthFromProbe(authProbe);
  const studioKey = key;
  let accountKey = studioKey;
  if (!accountKey) {
    const read = yield* readVibeKey({
      environment,
      homeDirectory: limitsHome(environment, homeDirectory),
      platform: process.platform,
    });
    if (!read.found) {
      return snapshot(
        settings,
        checkedAt,
        {
          installed: true,
          version,
          status: subscription.ready ? "ready" : "warning",
          auth: subscription.auth,
          message: `${VIBE_SPEND_STATUS} ${subscription.detail} ${VIBE_SIGN_IN_FOR_USAGE}`,
          usageLimits: makeUnavailableUsageLimits({
            checkedAt,
            reason: "probeFailed",
            message: VIBE_SIGN_IN_FOR_USAGE,
          }),
        },
        VIBE_BUILT_IN_MODELS,
      );
    }
    accountKey = read.key;
  }
  const account = yield* readMistralAccount(accountKey).pipe(
    Effect.timeoutOption(resolveProviderProbeTimeoutMs("mistral", AUTH_PROBE_TIMEOUT_MS, {})),
    Effect.result,
  );
  const readNote = studioKey ? VIBE_API_KEY_READ : undefined;
  if (Result.isFailure(account) || Option.isNone(account.success)) {
    return snapshot(
      settings,
      checkedAt,
      {
        installed: true,
        version,
        status: "warning",
        auth: subscription.auth,
        message: [VIBE_SPEND_STATUS, subscription.detail, readNote, "Could not read the allowance rows."]
          .filter((part) => part !== undefined && part.length > 0)
          .join(" "),
        usageLimits: makeUnavailableUsageLimits({
          checkedAt,
          reason: "probeFailed",
          message: "Could not read the Mistral allowance rows.",
        }),
      },
      VIBE_BUILT_IN_MODELS,
    );
  }
  const bodies = account.success.value;
  const plan = mistralSubscriptionSummary(bodies.subscription);
  return snapshot(
    settings,
    checkedAt,
    {
      installed: true,
      version,
      status: subscription.ready ? "ready" : "warning",
      auth: subscription.auth,
      message: [
        VIBE_SPEND_STATUS,
        subscription.detail,
        readNote,
        plan.planName ? `Plan: ${plan.planName}.` : undefined,
      ]
        .filter((part) => part !== undefined && part.length > 0)
        .join(" "),
      usageLimits: limitsFromAccount(checkedAt, bodies.budget, []),
    },
    VIBE_BUILT_IN_MODELS,
  );
});

function vibeAuthFromProbe(result: VibeAuthProbeResult): {
  readonly auth: ServerProviderAuth;
  readonly detail: string;
  readonly ready: boolean;
} {
  if (!result.ok) {
    return { auth: { status: "unknown" }, detail: result.detail, ready: false };
  }
  const remote = result.delegated
    ? ""
    : " This Vibe build did not advertise remote browser sign-in.";
  const source = classifyVibeCredential(result.report);
  switch (source.kind) {
    case "subscription":
      return {
        auth: {
          status: "authenticated",
          type: "vibe_subscription",
          label:
            source.store === "os_keyring" ? "Mistral Vibe account" : "Mistral Vibe account file",
          canLogout: source.signOutAvailable,
        },
        detail:
          (source.store === "os_keyring"
            ? "Signed in through the OS keyring."
            : "Signed in through the Vibe home environment file.") + remote,
        ready: true,
      };
    case "signed_out":
      return {
        auth: { status: "unauthenticated", type: "vibe_subscription" },
        detail: `Sign in through Mistral AI Studio.${remote}`,
        ready: false,
      };
    case "process_api_key":
      return {
        auth: { status: "unauthenticated", type: "api_key" },
        detail: `A process API key overrides the Vibe subscription. Sign in through Mistral AI Studio.${remote}`,
        ready: false,
      };
    case "unsupported":
    case "unreadable":
      return { auth: { status: "unknown" }, detail: `${source.detail}${remote}`, ready: false };
  }
}

const accountSnapshot = Effect.fn("MistralProvider.accountSnapshot")(function* (
  settings: MistralSettings,
  checkedAt: string,
  key: string,
  api: boolean,
  version: string | null,
) {
  const account = yield* readMistralAccount(key).pipe(
    Effect.timeoutOption(resolveProviderProbeTimeoutMs("mistral", AUTH_PROBE_TIMEOUT_MS, {})),
    Effect.result,
  );
  if (Result.isFailure(account) || Option.isNone(account.success)) {
    const auth: ServerProviderAuth = { status: "unauthenticated", type: "api_key" };
    return snapshot(
      settings,
      checkedAt,
      {
        installed: true,
        version,
        status: "error",
        auth,
        message: `${api ? API_SPEND_STATUS : VIBE_SPEND_STATUS} Could not read the Mistral account.`,
        usageLimits: makeUnavailableUsageLimits({
          checkedAt,
          reason: "probeFailed",
          message: "Could not read the Mistral account.",
        }),
      },
      api ? [] : VIBE_BUILT_IN_MODELS,
    );
  }
  const bodies = account.success.value;
  const subscription = mistralSubscriptionSummary(bodies.subscription);
  const apiCatalog = mistralModelsFromCatalog(bodies.models);
  // Vibe custom models are session ids for vibe-acp, not API model ids.
  const apiModels = providerModelsFromSettings(
    apiCatalog,
    api ? settings.customModels : [],
    EMPTY_CAPABILITIES,
  );
  const auth: ServerProviderAuth = {
    status: "authenticated",
    type: "api_key",
    label: subscription.planName ?? "Mistral API key",
  };
  return snapshot(
    settings,
    checkedAt,
    {
      installed: true,
      version,
      status: "ready",
      auth,
      message: statusMessage(
        settings.allowance,
        subscription.planName,
        subscription.paygEnabled || subscription.vibePaygEnabled,
      ),
      usageLimits: limitsFromAccount(checkedAt, bodies.budget, harnessModelIds(apiModels)),
    },
    api ? apiCatalog : VIBE_BUILT_IN_MODELS,
  );
});
