import { ProviderSetupError, type ProviderInstanceId } from "@t3tools/contracts";
import type { ProviderAuthController } from "@t3tools/provider-core/server/auth";
import * as ProviderAuthFlow from "@t3tools/provider-core/server/providerAuthFlow";
import {
  includedApiAuth,
  type IncludedApiKeyStore,
} from "@t3tools/provider-core/server/includedApiKey";
import { CLAUDE_HOST_LOGIN_METHOD_ID } from "@t3tools/shared/subscriptionAccounts";
import * as Effect from "effect/Effect";
import type * as Redacted from "effect/Redacted";
import type * as Scope from "effect/Scope";

import { runClaudeHostLogin, type ClaudeHostLoginConnection } from "./ClaudeHostLogin.ts";
import {
  CLAUDE_SETUP_TOKEN_METHOD_ID,
  runClaudeSetupToken,
  type ClaudeSetupTokenConnection,
} from "./ClaudeSetupToken.ts";

/** The preferred Claude sign-in: one long-lived token that the fleet shares with every host. */
export interface ClaudeSharedSignIn {
  readonly connect: Effect.Effect<ClaudeSetupTokenConnection, ProviderSetupError, Scope.Scope>;
  /** Saves the token on this instance, or removes it with `undefined`; true when it changed. */
  readonly save: (
    token: Redacted.Redacted<string> | undefined,
  ) => Effect.Effect<boolean, ProviderSetupError>;
}

const unadvertised = (instanceId: ProviderInstanceId) =>
  new ProviderSetupError({
    instanceId,
    operation: "start",
    detail: "This host does not advertise that sign-in method.",
  });

export const makeClaudeAuth = Effect.fn("makeClaudeAuth")(function* (options: {
  readonly instanceId: ProviderInstanceId;
  readonly connect: Effect.Effect<ClaudeHostLoginConnection, ProviderSetupError, Scope.Scope>;
  readonly timeoutMs?: number;
  readonly statusPollMs?: number;
  readonly onAuthenticated?: Effect.Effect<void>;
  readonly shared?: ClaudeSharedSignIn;
  /** Signs this host's own Claude Code login out. */
  readonly hostLogout?: Effect.Effect<void, ProviderSetupError>;
  /** The Anthropic API key that spends the plan's API credit. */
  readonly includedApi?: IncludedApiKeyStore;
  readonly onIncludedApiChanged?: Effect.Effect<void>;
}) {
  const { instanceId, shared } = options;
  const includedApi = includedApiAuth(options.includedApi, {
    fail: (operation, detail) => new ProviderSetupError({ instanceId, operation, detail }),
    ...(options.onIncludedApiChanged ? { onChanged: options.onIncludedApiChanged } : {}),
  });
  const controller = yield* ProviderAuthFlow.make({
    instanceId,
    credentialBinding: { owner: "provider", key: `claude-host:${instanceId}` },
    defaultMethodId: shared ? CLAUDE_SETUP_TOKEN_METHOD_ID : CLAUDE_HOST_LOGIN_METHOD_ID,
    ...(options.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs }),
    refreshMethodsAfterAuth: options.includedApi !== undefined,
    methods: Effect.map(includedApi.methods, (apiMethods) => [
      ...(shared
        ? [
            {
              id: CLAUDE_SETUP_TOKEN_METHOD_ID,
              name: "Sign in with Claude for every host",
              description:
                "Open Claude's sign-in page on any device. This host creates one long-lived sign-in, and the fleet shares it with every host.",
              type: "agent" as const,
              credentialScope: "fleet-replicable" as const,
              remoteCapable: true,
              preferred: true,
            },
          ]
        : []),
      {
        id: CLAUDE_HOST_LOGIN_METHOD_ID,
        name: "Sign in with Claude",
        description:
          "Open the provider page from this host's Claude Code login. A one-time code goes back to that same prompt. This host keeps the session.",
        type: "agent" as const,
        credentialScope: "per-host" as const,
        remoteCapable: true,
        preferred: shared === undefined,
      },
      ...apiMethods,
    ]),
    removeMethod: (methodId) =>
      includedApi.removeMethod(methodId) ??
      Effect.fail(
        new ProviderSetupError({
          instanceId,
          operation: "removeMethod",
          detail: "This sign-in cannot be removed here.",
        }),
      ),
    authenticate: (method, context) => {
      const apiKey = includedApi.authenticate(method, context);
      if (apiKey) return apiKey;
      if (method === CLAUDE_HOST_LOGIN_METHOD_ID)
        return options.connect.pipe(
          Effect.flatMap((connection) =>
            runClaudeHostLogin(
              instanceId,
              connection,
              context,
              options.statusPollMs === undefined ? {} : { statusPollMs: options.statusPollMs },
            ),
          ),
          Effect.andThen(options.onAuthenticated ?? Effect.void),
        );
      if (method === CLAUDE_SETUP_TOKEN_METHOD_ID && shared)
        return shared.connect.pipe(
          Effect.flatMap((connection) => runClaudeSetupToken(instanceId, connection, context)),
          Effect.flatMap(shared.save),
          Effect.andThen(options.onAuthenticated ?? Effect.void),
          Effect.asVoid,
        );
      return Effect.fail(unadvertised(instanceId));
    },
    logout: Effect.gen(function* () {
      const removedShared = shared ? yield* shared.save(undefined) : false;
      if (removedShared) {
        yield* options.onAuthenticated ?? Effect.void;
        return;
      }
      if (options.hostLogout) {
        yield* options.hostLogout;
        yield* options.onAuthenticated ?? Effect.void;
        return;
      }
      return yield* new ProviderSetupError({
        instanceId,
        operation: "logout",
        detail:
          "Sign out of Claude Code on this host with Claude Code. This app does not remove that session.",
      });
    }),
  });
  return {
    ...controller,
    credentialScope: shared ? "fleet-replicable" : "per-host",
    ...(shared || options.includedApi
      ? {
          // The fleet delivers another host's long-lived sign-in or API key here.
          installStaticCredential: (
            methodId: string,
            secret: Redacted.Redacted<string>,
            stopSessions: Effect.Effect<void, ProviderSetupError>,
          ) => {
            const apiKey = includedApi.install(methodId, secret);
            if (apiKey) return controller.adoptCredentials!(apiKey, stopSessions);
            return methodId === CLAUDE_SETUP_TOKEN_METHOD_ID && shared
              ? controller.adoptCredentials!(
                  shared.save(secret).pipe(
                    Effect.andThen(options.onAuthenticated ?? Effect.void),
                    Effect.asVoid,
                  ),
                  stopSessions,
                )
              : Effect.fail(unadvertised(instanceId));
          },
        }
      : {}),
  } satisfies ProviderAuthController;
});
