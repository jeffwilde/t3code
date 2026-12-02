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
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as HttpClient from "effect/http/HttpClient";
import { ChildProcess, type ChildProcessSpawner } from "effect/process";

import { readMistralAccount } from "./account.ts";
import {
  MISTRAL_API_KEY_ENV,
  mistralBudgetsToWindows,
  mistralModelsFromCatalog,
  mistralSubscriptionSummary,
} from "./billing.ts";
import { mistralHarnessBinding } from "./harness.ts";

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
  "This connection spends the Vibe allowance. Mistral's own harness over ACP spends this pool.";
export const API_SPEND_STATUS =
  "This connection spends the API allowance. A third-party harness spends this pool.";

const presentation = {
  displayName: "Mistral",
  showInteractionModeToggle: false,
  supportedRuntimeModes: ["approval-required"],
} as const;

const snapshot = (
  settings: MistralSettings,
  checkedAt: string,
  probe: ProviderProbeResult,
  models: ReadonlyArray<ServerProviderModel>,
) =>
  buildServerProvider({
    driver: MISTRAL_DRIVER_KIND,
    presentation,
    enabled: settings.enabled,
    checkedAt,
    models: providerModelsFromSettings(models, settings.customModels, EMPTY_CAPABILITIES),
    probe,
  });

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
        : "Mistral is disabled in T3 Code settings.",
    },
    settings.allowance === "api" ? [] : VIBE_BUILT_IN_MODELS,
  );
});

function apiKey(environment: NodeJS.ProcessEnv): string | undefined {
  const key = environment[MISTRAL_API_KEY_ENV]?.trim();
  return key ? key : undefined;
}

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
): Effect.fn.Return<
  ServerProviderDraft,
  never,
  ChildProcessSpawner.ChildProcessSpawner | SecureRandom.SecureRandom | HttpClient.HttpClient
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
        message: "Mistral is disabled in T3 Code settings.",
      },
      settings.allowance === "api" ? [] : VIBE_BUILT_IN_MODELS,
    );
  }

  const key = apiKey(environment);
  if (settings.allowance === "api") {
    return yield* apiSnapshot(settings, checkedAt, key);
  }
  return yield* vibeSnapshot(settings, environment, checkedAt, key);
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
        message: `${API_SPEND_STATUS} Set MISTRAL_API_KEY to publish the API allowance.`,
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
          ? "Mistral's harness (`vibe-acp`) is not installed or not on PATH."
          : "Failed to run `vibe-acp --version`.",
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
        message: "vibe-acp is installed but failed to run.",
      },
      VIBE_BUILT_IN_MODELS,
    );
  }
  if (!key) {
    return snapshot(
      settings,
      checkedAt,
      {
        installed: true,
        version,
        status: "warning",
        auth: { status: "unknown" },
        message: `${VIBE_SPEND_STATUS} Set MISTRAL_API_KEY to read the Vibe and API allowances.`,
        usageLimits: makeUnavailableUsageLimits({
          checkedAt,
          reason: "probeFailed",
          message: "Set MISTRAL_API_KEY to read the Vibe and API allowances.",
        }),
      },
      VIBE_BUILT_IN_MODELS,
    );
  }
  return yield* accountSnapshot(settings, checkedAt, key, false, version);
});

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
