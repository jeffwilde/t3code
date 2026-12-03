import * as HostProcess from "@t3tools/shared/HostProcess";
import { resolveSelfInvocation } from "@t3tools/shared/nodeRuntime";
import { readCustomModelEntries } from "@t3tools/shared/model";
import { ProviderDriverKind, type OrchestrationV2ProviderCapabilities } from "@t3tools/contracts";
import { MistralSettings } from "../settings.ts";
import type * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import type * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import type * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import type * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import type * as Scope from "effect/Scope";
import * as EffectAcpErrors from "effect-acp/errors";

import * as AcpSessionRuntime from "@t3tools/provider-acp/server/AcpSessionRuntime";
import {
  AcpProviderCapabilitiesV2,
  makeAcpAdapterV2,
  type AcpAdapterV2ExtensionContext,
  type AcpAdapterV2Flavor,
  type AcpAdapterV2RuntimeInput,
} from "@t3tools/provider-acp/server/adapter";
import { makeAcpNativeLoggerFactory } from "@t3tools/provider-acp/server/nativeLogging";
import {
  ProviderAdapterDriverCreateError,
  type ProviderAdapterDriver,
  type ProviderAdapterDriverCreateInput,
} from "@t3tools/provider-core/server/adapterDriver";
import { makeProviderFailure } from "@t3tools/provider-core/server/failure";
import {
  VIBE_CLIENT_CAPABILITIES_META,
  vibeRuntimeEnvironment,
} from "./vibeAuthContract.ts";
import type * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import { mergeProviderInstanceEnvironment } from "@t3tools/provider-core/server/instanceEnvironment";
import type * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import * as ProviderEventLoggers from "@t3tools/provider-core/server/ProviderEventLoggers";
import type * as ProviderHost from "@t3tools/provider-core/server/ProviderHost";

const MISTRAL_PROVIDER = ProviderDriverKind.make("mistral");
const DEFAULT_MISTRAL_SETTINGS = Schema.decodeSync(MistralSettings)({});
const isAcpRequestError = Schema.is(EffectAcpErrors.AcpRequestError);

/** Mistral Vibe's application rate-limit code, outside ACP. */
const MISTRAL_VIBE_RATE_LIMITED = -31001;

const MistralVibeSessionRetrying = Schema.Struct({
  sessionId: Schema.String,
  category: Schema.Literals(["rate_limited", "server_error", "timed_out", "connection", "unknown"]),
  detail: Schema.String,
});

/**
 * An API-allowance instance must not spawn vibe-acp. That binary spends the Vibe allowance.
 * Turns that spend the API allowance run in another harness.
 */
export class MistralApiAllowanceSessionError extends Schema.TaggedError<
  MistralApiAllowanceSessionError,
  { readonly brand: unique symbol }
>()("MistralApiAllowanceSessionError", {}) {
  override get message(): string {
    return "This instance publishes the API allowance for another harness. Start the thread in OpenCode, or a similar harness, and select a Mistral model.";
  }
}

const MistralCapabilitiesV2 = {
  ...AcpProviderCapabilitiesV2,
  threads: {
    ...AcpProviderCapabilitiesV2.threads,
    canRollbackThread: false,
    canForkThread: false,
    canForkFromTurn: false,
  },
  turns: {
    ...AcpProviderCapabilitiesV2.turns,
    supportsActiveSteering: false,
    supportsSteeringByInterruptRestart: false,
  },
} satisfies OrchestrationV2ProviderCapabilities;

function registerMistralExtensions(context: AcpAdapterV2ExtensionContext) {
  return context.runtime.handleExtNotification(
    "_session/retrying",
    MistralVibeSessionRetrying,
    (notice) =>
      context.reportProviderRetry({
        sessionId: notice.sessionId,
        failure: makeProviderFailure({
          message: notice.detail,
          class:
            notice.category === "rate_limited"
              ? "usage_limit"
              : notice.category === "unknown"
                ? "provider_error"
                : "transport_error",
          retryable: true,
        }),
      }),
  );
}

function mistralPromptFailure(cause: unknown) {
  return makeProviderFailure({
    cause,
    ...(isAcpRequestError(cause)
      ? {
          message: cause.errorMessage,
          code: String(cause.code),
          class:
            cause.code === MISTRAL_VIBE_RATE_LIMITED
              ? ("usage_limit" as const)
              : ("provider_error" as const),
        }
      : { class: "provider_error" as const }),
  });
}

function makeMistralRuntime(
  settings: MistralSettings,
  environment: NodeJS.ProcessEnv,
): AcpAdapterV2Flavor["makeRuntime"] {
  return (input) =>
    Effect.gen(function* (): Effect.fn.Return<
      AcpSessionRuntime.AcpSessionRuntime["Service"],
      EffectAcpErrors.AcpError,
      | ChildProcessSpawner.ChildProcessSpawner
      | SecureRandom.SecureRandom
      | Scope.Scope
    > {
      const command = settings.binaryPath || "vibe-acp";
      if (settings.allowance === "api") {
        return yield* new EffectAcpErrors.AcpSpawnError({
          command,
          cause: new MistralApiAllowanceSessionError(),
        });
      }
      // runtimePolicy is T3's turn policy. The ACP session runtime does not accept it.
      const { runtimePolicy: _runtimePolicy, processEnvironment, ...runtimeInput } = input;
      const context = yield* Layer.build(
        AcpSessionRuntime.layer({
          ...runtimeInput,
          spawn: {
            command,
            args: [],
            cwd: input.cwd,
            // A direct API key must not override the Vibe & Studio keyring credential.
            env: vibeRuntimeEnvironment({ ...environment, ...processEnvironment }),
          },
          cancelBehavior: "wait-for-prompt",
          customModels: readCustomModelEntries(settings.customModels).map((entry) => entry.slug),
        }),
      );
      return yield* Effect.service(AcpSessionRuntime.AcpSessionRuntime).pipe(
        Effect.provide(context),
      );
    });
}

function makeMistralAcpAdapterFlavor(
  settings: MistralSettings,
  environment: NodeJS.ProcessEnv,
): AcpAdapterV2Flavor {
  return {
    driver: MISTRAL_PROVIDER,
    capabilities: MistralCapabilitiesV2,
    customModels: readCustomModelEntries(settings.customModels).map((entry) => entry.slug),
    clientCapabilitiesMeta:
      settings.allowance === "vibe" ? VIBE_CLIENT_CAPABILITIES_META : undefined,
    makeRuntime: makeMistralRuntime(settings, environment),
    ...(settings.allowance === "vibe"
      ? { registerExtensions: registerMistralExtensions, promptFailure: mistralPromptFailure }
      : {}),
  };
}

export interface MistralAdapterV2Options {
  readonly instanceId: Parameters<typeof makeAcpAdapterV2>[0]["instanceId"];
  readonly settings: MistralSettings;
  readonly environment: NodeJS.ProcessEnv;
  readonly selfInvocation: Parameters<typeof makeAcpAdapterV2>[0]["selfInvocation"];
  readonly nativeLogging?: Parameters<typeof makeAcpAdapterV2>[0]["nativeLogging"];
}

const makeMistralAdapterV2 = Effect.fn("makeMistralAdapterV2")(function* (
  options: MistralAdapterV2Options,
) {
  return yield* makeAcpAdapterV2({
    instanceId: options.instanceId,
    flavor: makeMistralAcpAdapterFlavor(options.settings, options.environment),
    selfInvocation: options.selfInvocation,
    ...(options.nativeLogging === undefined ? {} : { nativeLogging: options.nativeLogging }),
  });
});

export type MistralAdapterV2DriverEnv =
  | ChildProcessSpawner.ChildProcessSpawner
  | SecureRandom.SecureRandom
  | FileSystem.FileSystem
  | IdAllocator.IdAllocatorV2
  | Path.Path
  | McpProviderSessions.McpProviderSessions
  | ProviderEventLoggers.ProviderEventLoggers
  | ProviderHost.ProviderHost;

export const makeMistralAdapterV2Driver = (): ProviderAdapterDriver<
  MistralSettings,
  MistralAdapterV2DriverEnv
> => ({
  driverKind: MISTRAL_PROVIDER,
  configSchema: MistralSettings,
  defaultConfig: (): MistralSettings => DEFAULT_MISTRAL_SETTINGS,
  create: Effect.fn("MistralAdapterV2Driver.create")(
    function* (input: ProviderAdapterDriverCreateInput<MistralSettings>) {
      const hostEnvironment = yield* HostProcess.Environment;
      const selfInvocation = yield* resolveSelfInvocation();
      const providerEventLoggers = yield* ProviderEventLoggers.ProviderEventLoggers;
      const makeNativeLogger = yield* makeAcpNativeLoggerFactory();
      return yield* makeMistralAdapterV2({
        instanceId: input.instanceId,
        settings: { ...input.config, enabled: input.enabled },
        environment: yield* mergeProviderInstanceEnvironment(input.environment, hostEnvironment),
        selfInvocation,
        nativeLogging: (threadId) =>
          makeNativeLogger({
            nativeEventLogger: providerEventLoggers.native,
            provider: MISTRAL_PROVIDER,
            threadId,
          }),
      });
    },
    (effect, input) =>
      effect.pipe(
        Effect.mapError(
          (cause) =>
            new ProviderAdapterDriverCreateError({
              driver: MISTRAL_PROVIDER,
              instanceId: input.instanceId,
              detail: "Failed to create Mistral ACP adapter.",
              cause,
            }),
        ),
      ),
  ),
});
