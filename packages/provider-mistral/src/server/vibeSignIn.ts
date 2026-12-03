import {
  ProviderSetupError,
  type ProviderAuthMethod,
  type ProviderInstanceId,
} from "@t3tools/contracts";
import * as NodeOS from "node:os";
import * as Clock from "effect/Clock";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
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
  classifyVibeAuthError,
  classifyVibeCredential,
  delegatedAuthCompleteParams,
  delegatedAuthStartParams,
  parseDelegatedAuthComplete,
  parseDelegatedAuthStart,
  parseVibeAuthStatus,
  vibeRuntimeEnvironment,
} from "./vibeAuthContract.ts";

const isAcpRequestError = Schema.is(EffectAcpErrors.AcpRequestError);
const isSetupError = Schema.is(ProviderSetupError);

const METHOD: ProviderAuthMethod = {
  id: VIBE_DELEGATED_AUTH_METHOD,
  name: "Sign in through Mistral AI Studio",
  description:
    "Sign into Mistral Vibe through your Mistral AI Studio account. This uses the Vibe & Studio subscription. A direct API key is a separate connection.",
  type: "agent",
};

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
}): Effect.fn.Return<
  ProviderAuthController,
  ProviderSetupError,
  ChildProcessSpawner.ChildProcessSpawner | SecureRandom.SecureRandom | Scope.Scope
> {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const random = yield* SecureRandom.SecureRandom;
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

  const authenticate = Effect.fn("makeVibeSubscriptionAuth.authenticate")(function* (
    methodId: string,
    context: ProviderAuthFlow.ProviderAuthFlowContext,
  ) {
    if (methodId !== VIBE_DELEGATED_AUTH_METHOD) {
      return yield* failure("start", "Mistral Vibe does not advertise this sign-in method.");
    }
    const runtimeScope = yield* Effect.scope;
    const runtime = yield* open(runtimeScope, "start");
    const initialized = yield* runtime.initialize().pipe(
      Effect.mapError((cause) => failure("start", "Mistral Vibe did not start its sign-in.", cause)),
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
      yield* runtime.request("authenticate", delegatedAuthStartParams()).pipe(
        Effect.mapError((cause) => failure("start", failureDetail(cause), cause)),
      ),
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
    const completed = yield* runtime
      .request("authenticate", delegatedAuthCompleteParams(started.attemptId))
      .pipe(
        Effect.timeoutOrElse({
          duration: Duration.millis(pollMs),
          orElse: () => Effect.fail(failure("start", VIBE_SIGN_IN_EXPIRED)),
        }),
        Effect.mapError((cause) =>
          isSetupError(cause) ? cause : failure("start", failureDetail(cause), cause),
        ),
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
      yield* runtime.initialize().pipe(
        Effect.mapError((cause) => failure("logout", "Mistral Vibe did not start for sign-out.", cause)),
      );
      yield* runtime.request(VIBE_AUTH_SIGN_OUT_METHOD, {}).pipe(
        Effect.mapError((cause) => failure("logout", failureDetail(cause), cause)),
      );
      yield* options.onChanged;
    }),
  );

  return yield* ProviderAuthFlow.make({
    instanceId: options.instanceId,
    credentialBinding: { owner: "provider", key: "mistral:vibe-subscription" },
    methods: Effect.succeed([METHOD]),
    defaultMethodId: VIBE_DELEGATED_AUTH_METHOD,
    timeoutMs: 10 * 60 * 1000,
    authenticate,
    logout,
  });
});
