import {
  ProviderSetupError,
  type ProviderAuthMethod,
  type ProviderInstanceId,
} from "@t3tools/contracts";
import * as NodeOS from "node:os";
import * as Clock from "effect/Clock";
import * as Duration from "effect/Duration";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as Schedule from "effect/Schedule";
import * as Scope from "effect/Scope";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as EffectAcpErrors from "effect-acp/errors";

import * as AcpSessionRuntime from "@t3tools/provider-acp/server/AcpSessionRuntime";
import * as ProviderAuthFlow from "@t3tools/provider-core/server/providerAuthFlow";
import type { ProviderAuthController } from "@t3tools/provider-core/server/auth";

import {
  VIBE_AUTH_SIGN_OUT_METHOD,
  VIBE_AUTH_STATUS_METHOD,
  VIBE_CLIENT_CAPABILITIES_META,
  VIBE_DELEGATED_AUTH_METHOD,
  VIBE_SIGN_IN_EXPIRED,
  VIBE_SIGN_IN_FAILED,
  VIBE_SIGN_IN_RATE_LIMITED,
  classifyVibeAuthError,
  classifyVibeCredential,
  delegatedAuthCompleteParams,
  delegatedAuthStartParams,
  isTransientVibeStatusError,
  isVibeExchangeFailure,
  parseDelegatedAuthComplete,
  parseDelegatedAuthStart,
  parseVibeAuthStatus,
  vibeLogShowsRateLimit,
  vibeRuntimeEnvironment,
} from "./vibeAuthContract.ts";
import type { StudioKeyStore } from "./studioKey.ts";
import {
  isPlausibleMistralKey,
  vibeHomeDirectory,
  writeVibeKey,
  type VibeKeyLocation,
} from "./vibeKeyStore.ts";

export const STUDIO_API_KEY_METHOD = "studio-api-key";
const STUDIO_KEY_FIELD = "apiKey";

/**
 * Between sign-in polls: 5s, doubling to at most a minute. Each poll asks Mistral, which rate
 * limits sign-in, so a fast fixed interval spent the limit and failed the exchange.
 */
export const VIBE_SIGN_IN_RETRY = Schedule.min([
  Schedule.exponential("5 seconds"),
  Schedule.spaced("1 minute"),
]);
/** A failed key exchange is retried this many times, since each try is another Mistral request. */
const MAX_EXCHANGE_RETRIES = 2;

const isAcpRequestError = Schema.is(EffectAcpErrors.AcpRequestError);
const isSetupError = Schema.is(ProviderSetupError);

const METHOD: ProviderAuthMethod = {
  id: VIBE_DELEGATED_AUTH_METHOD,
  name: "Sign in through Mistral AI Studio",
  description:
    "Sign into Mistral Vibe through your Mistral AI Studio account. This uses the Vibe & Studio subscription, and the key it creates is shared with every host.",
  type: "agent",
  credentialScope: "fleet-replicable",
  remoteCapable: true,
  preferred: true,
};

const studioMethod = (stored: boolean): ProviderAuthMethod => ({
  id: STUDIO_API_KEY_METHOD,
  name: "Mistral AI Studio API key",
  description:
    "Funds the API route: threads on that route spend the API allowance. The key is shared with every host.",
  type: "credentials",
  credentialScope: "fleet-replicable",
  remoteCapable: true,
  canRemove: stored,
});

function setupError(
  instanceId: ProviderInstanceId,
  operation: string,
  detail: string,
  cause?: unknown,
) {
  return new ProviderSetupError({ instanceId, operation, detail, cause });
}

function failureDetail(cause: unknown): string {
  const error = isAcpRequestError(cause)
    ? cause.errorMessage
    : cause instanceof Error
      ? cause.message
      : "";
  const classified = classifyVibeAuthError(error);
  return classified.state === "succeeded" ? VIBE_SIGN_IN_FAILED : classified.detail;
}

export const makeVibeSubscriptionAuth = Effect.fn("makeVibeSubscriptionAuth")(function* (options: {
  readonly instanceId: ProviderInstanceId;
  readonly command: string;
  readonly environment: NodeJS.ProcessEnv;
  readonly onChanged: Effect.Effect<void>;
  readonly studio: StudioKeyStore;
  /** Where this host's Vibe reads its key; an installed Vibe key is written there. */
  readonly vibeHome: Omit<VibeKeyLocation, "platform">;
}): Effect.fn.Return<
  ProviderAuthController,
  ProviderSetupError,
  | ChildProcessSpawner.ChildProcessSpawner
  | SecureRandom.SecureRandom
  | FileSystem.FileSystem
  | Path.Path
  | Scope.Scope
> {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const random = yield* SecureRandom.SecureRandom;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const environment = vibeRuntimeEnvironment(options.environment);
  const failure = (operation: string, detail: string, cause?: unknown) =>
    setupError(options.instanceId, operation, detail, cause);

  const open = (runtimeScope: Scope.Scope, operation: string) =>
    Effect.gen(function* () {
      const context = yield* Layer.build(
        AcpSessionRuntime.layer({
          spawn: {
            command: options.command,
            args: [],
            cwd: NodeOS.tmpdir(),
            env: environment,
          },
          cwd: NodeOS.tmpdir(),
          authenticateOnAuthRequired: false,
          clientCapabilities: {
            fs: { readTextFile: false, writeTextFile: false },
            terminal: false,
            _meta: VIBE_CLIENT_CAPABILITIES_META,
          },
          clientInfo: { name: "t3-code", version: "0.0.0" },
        }),
      );
      return yield* Effect.service(AcpSessionRuntime.AcpSessionRuntime).pipe(
        Effect.provide(context),
      );
    }).pipe(
      Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
      Effect.provideService(SecureRandom.SecureRandom, random),
      Effect.provideService(Scope.Scope, runtimeScope),
      Effect.mapError((cause) =>
        isSetupError(cause) ? cause : failure(operation, VIBE_SIGN_IN_FAILED, cause),
      ),
    );

  // Vibe's exchange error leaves out Mistral's status code; its own log has it.
  const vibeLogRateLimited = fileSystem
    .readFileString(
      path.join(
        vibeHomeDirectory(options.vibeHome.environment, options.vibeHome.homeDirectory, path),
        "logs",
        "vibe.log",
      ),
    )
    .pipe(
      Effect.map((log) => vibeLogShowsRateLimit(log.slice(-16_384))),
      Effect.orElseSucceed(() => false),
    );

  const studioFailure = (operation: string, detail: string) => (cause: unknown) =>
    failure(operation, detail, cause);

  const enterStudioKey = Effect.fn("makeVibeSubscriptionAuth.enterStudioKey")(function* (
    context: ProviderAuthFlow.ProviderAuthFlowContext,
  ) {
    if (options.studio.configured)
      return yield* failure("start", "This connection uses the API key in its settings.");
    const entered = yield* Deferred.make<string>();
    yield* context.setInteraction(
      {
        type: "credentials",
        id: STUDIO_API_KEY_METHOD,
        fields: [{ name: STUDIO_KEY_FIELD, label: "Mistral AI Studio API key", secret: true }],
      },
      (response) => {
        const value =
          response.type === "credentials" ? response.values[STUDIO_KEY_FIELD]?.trim() : undefined;
        return value && isPlausibleMistralKey(value)
          ? Deferred.succeed(entered, value).pipe(Effect.asVoid)
          : Effect.fail(failure("respond", "Enter a Mistral AI Studio API key."));
      },
    );
    const key = yield* Deferred.await(entered);
    // The engine interrupts a response still running when the flow ends; let it return first.
    yield* Effect.yieldNow;
    yield* context.verifying;
    yield* options.studio
      .save(key)
      .pipe(Effect.mapError(studioFailure("start", "Could not save the API key on this host.")));
    yield* options.onChanged;
  });

  const authenticate = Effect.fn("makeVibeSubscriptionAuth.authenticate")(function* (
    methodId: string,
    context: ProviderAuthFlow.ProviderAuthFlowContext,
  ) {
    if (methodId === STUDIO_API_KEY_METHOD) return yield* enterStudioKey(context);
    if (methodId !== VIBE_DELEGATED_AUTH_METHOD) {
      return yield* failure("start", "Mistral Vibe does not advertise this sign-in method.");
    }
    const runtimeScope = yield* Effect.scope;
    const runtime = yield* open(runtimeScope, "start");
    const initialized = yield* runtime
      .initialize()
      .pipe(
        Effect.mapError((cause) =>
          failure("start", "Mistral Vibe did not start its sign-in.", cause),
        ),
      );
    if (!initialized.authMethods?.some((method) => method.id === VIBE_DELEGATED_AUTH_METHOD)) {
      return yield* failure(
        "start",
        "This Vibe build does not advertise Mistral AI Studio sign-in for a remote client.",
      );
    }
    const current = parseVibeAuthStatus(
      yield* runtime
        .request(VIBE_AUTH_STATUS_METHOD, {})
        .pipe(Effect.orElseSucceed(() => undefined)),
    );
    if (current && classifyVibeCredential(current).kind === "subscription") {
      yield* options.onChanged;
      return;
    }
    const started = parseDelegatedAuthStart(
      yield* runtime
        .request("authenticate", delegatedAuthStartParams())
        .pipe(Effect.mapError((cause) => failure("start", failureDetail(cause), cause))),
    );
    if (started.state !== "started") {
      return yield* failure(
        "start",
        started.state === "succeeded" ? VIBE_SIGN_IN_FAILED : started.detail,
      );
    }
    yield* context.setInteraction({
      type: "browser",
      id: VIBE_DELEGATED_AUTH_METHOD,
      url: started.signInUrl,
      requiresConsent: false,
    });
    const vendorExpiresAt = Date.parse(started.expiresAt);
    const now = yield* Clock.currentTimeMillis;
    const flowRemaining = context.expiresAt - now;
    const vendorRemaining = Number.isNaN(vendorExpiresAt) ? flowRemaining : vendorExpiresAt - now;
    const remaining = Math.min(flowRemaining, vendorRemaining);
    if (remaining <= 0) return yield* failure("start", VIBE_SIGN_IN_EXPIRED);
    // Stay inside the flow deadline. A longer vendor expiry is cut by that deadline,
    // and Node would otherwise collapse a delay above 2^31-1 ms into 1 ms.
    const pollMs = Math.max(1, Math.floor(remaining));
    let exchangeRetries = 0;
    const completed = yield* runtime
      .request("authenticate", delegatedAuthCompleteParams(started.attemptId))
      .pipe(
        Effect.mapError((cause) => failure("start", failureDetail(cause), cause)),
        // A failed status poll or a rate-limited answer is not the end of the attempt: ask again,
        // backing off, until the deadline. A failed key exchange is tried again only a few times.
        Effect.retry({
          schedule: VIBE_SIGN_IN_RETRY,
          while: (error) => {
            if (isTransientVibeStatusError(error.detail)) return true;
            if (!isVibeExchangeFailure(error.detail) || exchangeRetries >= MAX_EXCHANGE_RETRIES)
              return false;
            exchangeRetries += 1;
            return true;
          },
        }),
        Effect.catchIf(
          (error) => isVibeExchangeFailure(error.detail),
          (error) =>
            vibeLogRateLimited.pipe(
              Effect.flatMap((limited) =>
                Effect.fail(limited ? failure("start", VIBE_SIGN_IN_RATE_LIMITED, error) : error),
              ),
            ),
        ),
        Effect.timeoutOrElse({
          duration: Duration.millis(pollMs),
          orElse: () => Effect.fail(failure("start", VIBE_SIGN_IN_EXPIRED)),
        }),
      );
    const outcome = parseDelegatedAuthComplete(completed);
    if (outcome.state !== "succeeded") {
      return yield* failure("start", outcome.detail);
    }
    yield* options.onChanged;
  });

  const logout = Effect.scoped(
    Effect.gen(function* () {
      const runtime = yield* open(yield* Effect.scope, "logout");
      yield* runtime
        .initialize()
        .pipe(
          Effect.mapError((cause) =>
            failure("logout", "Mistral Vibe did not start for sign-out.", cause),
          ),
        );
      yield* runtime
        .request(VIBE_AUTH_SIGN_OUT_METHOD, {})
        .pipe(Effect.mapError((cause) => failure("logout", failureDetail(cause), cause)));
      if (!options.studio.configured)
        yield* options.studio.clear.pipe(
          Effect.mapError(studioFailure("logout", "Could not remove the API key on this host.")),
        );
      yield* options.onChanged;
    }),
  );

  const methods = options.studio.configured
    ? Effect.succeed([METHOD])
    : options.studio.read.pipe(
        Effect.map((stored) => [METHOD, studioMethod(stored !== undefined)]),
      );

  const flow = yield* ProviderAuthFlow.make({
    instanceId: options.instanceId,
    credentialBinding: { owner: "provider", key: "mistral:vibe-subscription" },
    methods,
    defaultMethodId: VIBE_DELEGATED_AUTH_METHOD,
    refreshMethodsAfterAuth: true,
    timeoutMs: 10 * 60 * 1000,
    authenticate,
    logout,
    removeMethod: (methodId) =>
      methodId === STUDIO_API_KEY_METHOD && !options.studio.configured
        ? options.studio.clear.pipe(
            Effect.mapError(
              studioFailure("removeMethod", "Could not remove the API key on this host."),
            ),
            Effect.andThen(options.onChanged),
          )
        : Effect.fail(failure("removeMethod", "This sign-in cannot be removed here.")),
  });

  /** Another host's key: the Vibe key goes where this host's Vibe reads it first. */
  const installStaticCredential = Effect.fn("makeVibeSubscriptionAuth.installStaticCredential")(
    function* (
      methodId: string,
      secret: Redacted.Redacted<string>,
      stopSessions: Effect.Effect<void, ProviderSetupError>,
    ) {
      const key = Redacted.value(secret).trim();
      if (!isPlausibleMistralKey(key))
        return yield* failure("install", "The shared Mistral key could not be read.");
      const write =
        methodId === VIBE_DELEGATED_AUTH_METHOD
          ? writeVibeKey(options.vibeHome, key).pipe(
              Effect.provideService(FileSystem.FileSystem, fileSystem),
              Effect.provideService(Path.Path, path),
              Effect.mapError(
                studioFailure("install", "Could not save the Vibe key on this host."),
              ),
            )
          : methodId === STUDIO_API_KEY_METHOD && !options.studio.configured
            ? options.studio
                .save(key)
                .pipe(
                  Effect.mapError(
                    studioFailure("install", "Could not save the API key on this host."),
                  ),
                )
            : Effect.fail(failure("install", "This connection does not take that key."));
      return yield* flow.adoptCredentials!(
        write.pipe(Effect.andThen(options.onChanged)),
        stopSessions,
      );
    },
  );

  return {
    ...flow,
    credentialScope: "fleet-replicable",
    installStaticCredential,
  } satisfies ProviderAuthController;
});
