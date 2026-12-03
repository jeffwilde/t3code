import * as HostProcess from "@t3tools/shared/HostProcess";
import { resolveSelfInvocation } from "@t3tools/shared/nodeRuntime";
import { readCustomModelEntries } from "@t3tools/shared/model";
import {
  ProviderDriverKind,
  type ModelSelection,
  type OrchestrationV2ProviderCapabilities,
  type ProviderInstanceEnvironment,
  type ProviderInstanceId,
  type ThreadId,
} from "@t3tools/contracts";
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
import { BurnRouteResolver } from "@t3tools/provider-core/server/burnRoutes";
import { makeProviderFailure } from "@t3tools/provider-core/server/failure";
import { MISTRAL_API_KEY_ENV } from "./billing.ts";
import { MISTRAL_API_ROUTE, resolveMistralRoute } from "./routes.ts";
import { MISTRAL_API_ROUTE_KEY_ENV } from "./studioKey.ts";
import { VIBE_CLIENT_CAPABILITIES_META, vibeRuntimeEnvironment } from "./vibeAuthContract.ts";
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
    return "This connection publishes the API allowance for another harness, so it does not run Mistral Vibe. Start the thread in OpenCode, or a similar harness, with a Mistral model.";
  }
}

/** A thread on the API route needs the Studio key, which this host does not have. */
export class MistralRouteUnavailableError extends Schema.TaggedError<
  MistralRouteUnavailableError,
  { readonly brand: unique symbol }
>()("MistralRouteUnavailableError", { routeId: Schema.String, detail: Schema.String }) {
  override get message(): string {
    return this.detail;
  }
}

/** How a Vibe session picks its credential per thread. */
export interface MistralRouting {
  readonly instanceId: ProviderInstanceId;
  /** The instance environment as configured, for the burn-route resolver. */
  readonly instanceEnvironment?: ProviderInstanceEnvironment | undefined;
  readonly defaultRouteId?: string | undefined;
  /** The Studio key for the API route: the instance environment's, else the one signed in here. */
  readonly studioKey: Effect.Effect<string | undefined>;
}

/**
 * `modelSelection` and `threadId` reach the runtime input once provider-acp passes them
 * (change request w5-001); until then every thread takes the instance's default route.
 */
type MistralRuntimeInput = AcpAdapterV2RuntimeInput & {
  readonly modelSelection?: ModelSelection | undefined;
  readonly threadId?: ThreadId | undefined;
};

/**
 * The spawn environment for one thread. The Vibe route never carries an API key, so Vibe uses
 * its own sign-in; the API route carries the Studio key, which Vibe prefers over its sign-in.
 * The burn-route resolver's overlay and strip apply last.
 */
export const mistralSpawnEnvironment = Effect.fn("mistralSpawnEnvironment")(function* (
  settings: MistralSettings,
  routing: MistralRouting,
  input: {
    readonly environment: NodeJS.ProcessEnv;
    readonly modelSelection?: ModelSelection | undefined;
    readonly threadId?: ThreadId | undefined;
  },
) {
  const routeId = resolveMistralRoute(
    input.modelSelection?.routeId,
    routing.defaultRouteId,
    settings.allowance,
  );
  const base = vibeRuntimeEnvironment(input.environment);
  let environment: NodeJS.ProcessEnv = base;
  const key = routeId === MISTRAL_API_ROUTE ? yield* routing.studioKey : undefined;
  if (routeId === MISTRAL_API_ROUTE) {
    if (!key) {
      return yield* new MistralRouteUnavailableError({
        routeId,
        detail: "The API route needs a Mistral AI Studio API key on this connection.",
      });
    }
    environment = { ...base, [MISTRAL_API_KEY_ENV]: key };
  }
  const resolver = yield* Effect.serviceOption(BurnRouteResolver);
  if (resolver._tag === "None") return environment;
  const stored = (routing.instanceEnvironment ?? []).flatMap((variable) =>
    typeof variable.value === "string" ? [{ ...variable, value: variable.value }] : [],
  );
  // A key entered in the app lives in T3's store; the resolver reads route keys by W6's name.
  const routeEnvironment =
    key && !stored.some((variable) => variable.name === MISTRAL_API_ROUTE_KEY_ENV)
      ? [...stored, { name: MISTRAL_API_ROUTE_KEY_ENV, value: key, sensitive: true }]
      : stored;
  const overlay = yield* resolver.value
    .resolveRoute({
      instanceId: routing.instanceId,
      routeId,
      threadId: input.threadId,
      environment: routeEnvironment,
    })
    .pipe(
      Effect.mapError(
        (cause) => new MistralRouteUnavailableError({ routeId, detail: cause.detail }),
      ),
    );
  const next: NodeJS.ProcessEnv = { ...environment, ...overlay.envOverlay };
  for (const name of overlay.strip) delete next[name];
  return next;
});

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

export function makeMistralRuntime(
  settings: MistralSettings,
  environment: NodeJS.ProcessEnv,
  routing: MistralRouting,
): AcpAdapterV2Flavor["makeRuntime"] {
  return (input: MistralRuntimeInput) =>
    Effect.gen(function* (): Effect.fn.Return<
      AcpSessionRuntime.AcpSessionRuntime["Service"],
      EffectAcpErrors.AcpError,
      ChildProcessSpawner.ChildProcessSpawner | SecureRandom.SecureRandom | Scope.Scope
    > {
      const command = settings.binaryPath || "vibe-acp";
      if (settings.allowance === "api") {
        return yield* new EffectAcpErrors.AcpSpawnError({
          command,
          cause: new MistralApiAllowanceSessionError(),
        });
      }
      // runtimePolicy is T3's turn policy. The ACP session runtime does not accept it.
      const {
        runtimePolicy: _runtimePolicy,
        processEnvironment,
        modelSelection,
        threadId,
        ...runtimeInput
      } = input;
      const spawnEnvironment = yield* mistralSpawnEnvironment(settings, routing, {
        environment: { ...environment, ...processEnvironment },
        modelSelection,
        threadId,
      }).pipe(Effect.mapError((cause) => new EffectAcpErrors.AcpSpawnError({ command, cause })));
      const context = yield* Layer.build(
        AcpSessionRuntime.layer({
          ...runtimeInput,
          spawn: {
            command,
            args: [],
            cwd: input.cwd,
            env: spawnEnvironment,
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
  routing: MistralRouting,
): AcpAdapterV2Flavor {
  return {
    driver: MISTRAL_PROVIDER,
    capabilities: MistralCapabilitiesV2,
    customModels: readCustomModelEntries(settings.customModels).map((entry) => entry.slug),
    clientCapabilitiesMeta:
      settings.allowance === "vibe" ? VIBE_CLIENT_CAPABILITIES_META : undefined,
    makeRuntime: makeMistralRuntime(settings, environment, routing),
    ...(settings.allowance === "vibe"
      ? { registerExtensions: registerMistralExtensions, promptFailure: mistralPromptFailure }
      : {}),
  };
}

export interface MistralAdapterV2Options {
  readonly instanceId: Parameters<typeof makeAcpAdapterV2>[0]["instanceId"];
  readonly settings: MistralSettings;
  readonly environment: NodeJS.ProcessEnv;
  readonly routing: MistralRouting;
  readonly selfInvocation: Parameters<typeof makeAcpAdapterV2>[0]["selfInvocation"];
  readonly nativeLogging?: Parameters<typeof makeAcpAdapterV2>[0]["nativeLogging"];
}

const makeMistralAdapterV2 = Effect.fn("makeMistralAdapterV2")(function* (
  options: MistralAdapterV2Options,
) {
  return yield* makeAcpAdapterV2({
    instanceId: options.instanceId,
    flavor: makeMistralAcpAdapterFlavor(options.settings, options.environment, options.routing),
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

export const makeMistralAdapterV2Driver = (
  studioKey: Effect.Effect<string | undefined> = Effect.undefined,
): ProviderAdapterDriver<MistralSettings, MistralAdapterV2DriverEnv> => ({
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
        routing: {
          instanceId: input.instanceId,
          instanceEnvironment: input.environment,
          defaultRouteId: input.defaultRouteId,
          studioKey,
        },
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
