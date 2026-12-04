import { ProviderInstanceId, ProviderSetupError, type CredentialScope } from "@t3tools/contracts";
import type { ProviderAuthController } from "@t3tools/provider-core/server/auth";
import type { ServerProviderDraft } from "@t3tools/provider-core/server/snapshotProbe";
import { CODEX_DEVICE_CODE_METHOD_ID } from "@t3tools/shared/subscriptionAccounts";
import type * as CodexClient from "effect-codex-app-server/client";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as ProviderAuthFlow from "@t3tools/provider-core/server/providerAuthFlow";
import {
  includedApiAuth,
  type IncludedApiKeyStore,
} from "@t3tools/provider-core/server/includedApiKey";
import type { ProviderAuthFlowContext } from "@t3tools/provider-core/server/providerAuthFlow";

import {
  CODEX_BROKERED_METHOD_ID,
  CodexBrokerBinding,
  type CodexBrokerBindingStore,
} from "./CodexChatGptBroker.ts";

export interface CodexDeviceCodeLogin {
  readonly loginId: string;
  readonly userCode: string;
  readonly verificationUrl: string;
  readonly completed: Effect.Effect<
    { readonly success: boolean; readonly error: string | null },
    ProviderSetupError
  >;
  readonly cancel: Effect.Effect<void>;
}

export interface CodexDeviceCodeConnection {
  readonly begin: Effect.Effect<CodexDeviceCodeLogin, ProviderSetupError>;
  readonly readAccount: Effect.Effect<
    { readonly type: string; readonly email: string | null } | null,
    ProviderSetupError
  >;
  readonly logout: Effect.Effect<void, ProviderSetupError>;
}

const httpsSignInUrl = (value: string): string | undefined => {
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" || url.username || url.password) return undefined;
    return url.toString();
  } catch {
    return undefined;
  }
};

const setupError = (instanceId: ProviderInstanceId, detail: string) =>
  new ProviderSetupError({ instanceId, operation: "start", detail });

const stopLogin = (login: CodexDeviceCodeLogin) =>
  Effect.uninterruptible(login.cancel.pipe(Effect.timeout("2 seconds"), Effect.ignore));

/**
 * Native Codex hosts can offer device-code sign-in. An API key or Bedrock
 * session stays on its own credential, so this control does not sign it out.
 */
export function offerNativeCodexDeviceCode(draft: ServerProviderDraft): ServerProviderDraft {
  const type = draft.auth.type;
  if (!draft.installed || type === "apiKey" || type === "amazonBedrock") return draft;
  return {
    ...draft,
    setup: { canAuthenticate: true, canInstall: draft.setup?.canInstall ?? false },
    auth: { ...draft.auth, canLogout: type === "chatgpt" },
  };
}

export const runCodexDeviceCodeSignIn = Effect.fn("runCodexDeviceCodeSignIn")(function* (
  instanceId: ProviderInstanceId,
  connection: CodexDeviceCodeConnection,
  context: ProviderAuthFlowContext,
) {
  const login = yield* connection.begin;
  const verificationUrl = httpsSignInUrl(login.verificationUrl);
  const userCode = login.userCode.trim();
  if (!verificationUrl || userCode.length === 0 || userCode.length > 256) {
    yield* stopLogin(login);
    return yield* setupError(
      instanceId,
      "Codex did not provide a device-code sign-in page. Start again.",
    );
  }
  yield* context.setInteraction({
    type: "deviceCode",
    id: context.flowId,
    url: verificationUrl,
    userCode,
  });
  const result = yield* login.completed.pipe(Effect.onInterrupt(() => stopLogin(login)));
  if (!result.success) {
    const error = result.error ?? "";
    return yield* setupError(
      instanceId,
      /expired/i.test(error)
        ? "Sign-in expired. Start again."
        : "ChatGPT device-code sign-in did not finish. Start again.",
    );
  }
  yield* context.verifying;
  const account = yield* connection.readAccount;
  if (account?.type !== "chatgpt") {
    return yield* setupError(
      instanceId,
      "The selected host did not report a ChatGPT account after device-code sign-in.",
    );
  }
});

const decodeBinding = Schema.decodeUnknownOption(Schema.fromJsonString(CodexBrokerBinding));

export const makeCodexDeviceCodeAuth = Effect.fn("makeCodexDeviceCodeAuth")(function* (options: {
  readonly instanceId: ProviderInstanceId;
  readonly connect: Effect.Effect<CodexDeviceCodeConnection, ProviderSetupError, Scope.Scope>;
  readonly timeoutMs?: number;
  /**
   * Fleet builds: the device-code sign-in becomes the fleet's custodian login, and the fleet binds
   * every other host's instance to it with `installStaticCredential(chatgpt-brokered, …)`.
   */
  readonly broker?: CodexBrokerBindingStore;
  /** The OpenAI API key that spends the plan's API credit. */
  readonly includedApi?: IncludedApiKeyStore;
  readonly onIncludedApiChanged?: Effect.Effect<void>;
}) {
  const scope: CredentialScope = options.broker ? "fleet-brokered" : "per-host";
  const includedApi = includedApiAuth(options.includedApi, {
    fail: (operation, detail) =>
      new ProviderSetupError({ instanceId: options.instanceId, operation, detail }),
    ...(options.onIncludedApiChanged ? { onChanged: options.onIncludedApiChanged } : {}),
  });
  const controller = yield* ProviderAuthFlow.make({
    instanceId: options.instanceId,
    credentialBinding: { owner: "provider", key: `codex-device:${options.instanceId}` },
    defaultMethodId: CODEX_DEVICE_CODE_METHOD_ID,
    ...(options.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs }),
    refreshMethodsAfterAuth: options.includedApi !== undefined,
    methods: Effect.map(includedApi.methods, (apiMethods) => [
      {
        id: CODEX_DEVICE_CODE_METHOD_ID,
        name: "Sign in with device code",
        description: options.broker
          ? "Open the provider page on a trusted device and enter the code. This host keeps the ChatGPT session and shares short-lived tokens with the other hosts."
          : "Open the provider page on a trusted device and enter the code. This host keeps the ChatGPT session.",
        type: "agent" as const,
        credentialScope: scope,
        remoteCapable: true,
        preferred: true,
      },
      ...apiMethods,
    ]),
    removeMethod: (methodId) =>
      includedApi.removeMethod(methodId) ??
      Effect.fail(setupError(options.instanceId, "This sign-in cannot be removed here.")),
    authenticate: (method, context) =>
      includedApi.authenticate(method, context) ??
      (method === CODEX_DEVICE_CODE_METHOD_ID
        ? options.connect.pipe(
            Effect.flatMap((connection) =>
              runCodexDeviceCodeSignIn(options.instanceId, connection, context),
            ),
          )
        : Effect.fail(
            setupError(options.instanceId, "This host does not advertise that sign-in method."),
          )),
    logout: Effect.gen(function* () {
      // A host on the fleet's shared sign-in leaves it first; its own login, if any, stays.
      if (options.broker && Option.isSome(yield* options.broker.read))
        return yield* options.broker.write(options.instanceId, undefined);
      return yield* Effect.scoped(
        options.connect.pipe(
          Effect.flatMap((connection) => connection.logout),
          Effect.mapError(
            () =>
              new ProviderSetupError({
                instanceId: options.instanceId,
                operation: "logout",
                detail: "Codex could not sign out of the ChatGPT account on this host.",
              }),
          ),
        ),
      );
    }),
  });
  const broker = options.broker;
  return {
    ...controller,
    credentialScope: scope,
    ...(broker || options.includedApi
      ? {
          installStaticCredential: (
            methodId: string,
            secret: Redacted.Redacted<string>,
            stopSessions: Effect.Effect<void, ProviderSetupError>,
          ) => {
            const apiKey = includedApi.install(methodId, secret);
            if (apiKey) return controller.adoptCredentials!(apiKey, stopSessions);
            if (!broker)
              return Effect.fail(
                setupError(options.instanceId, "This host does not accept that shared sign-in."),
              );
            return Option.match(
              methodId === CODEX_BROKERED_METHOD_ID
                ? decodeBinding(Redacted.value(secret))
                : Option.none(),
              {
                onNone: () =>
                  Effect.fail(
                    setupError(
                      options.instanceId,
                      "This host does not accept that shared sign-in.",
                    ),
                  ),
                onSome: (binding) =>
                  controller.adoptCredentials!(
                    broker.write(options.instanceId, binding),
                    stopSessions,
                  ),
              },
            );
          },
        }
      : {}),
  } satisfies ProviderAuthController;
});

type AppServerClient = CodexClient.CodexAppServerClient["Service"];

export const codexDeviceCodeConnection = (
  instanceId: ProviderInstanceId,
  client: AppServerClient,
): CodexDeviceCodeConnection => {
  const fail = (detail: string) => Effect.fail(setupError(instanceId, detail));
  return {
    begin: Effect.gen(function* () {
      const notices = yield* Queue.unbounded<{
        readonly success: boolean;
        readonly error?: string | null;
        readonly loginId?: string | null;
      }>();
      yield* client.handleServerNotification("account/login/completed", (params) =>
        Queue.offer(notices, params).pipe(Effect.asVoid),
      );
      const started = yield* client
        .request("account/login/start", { type: "chatgptDeviceCode" })
        .pipe(Effect.catch(() => fail("Codex could not start device-code sign-in.")));
      if (started.type !== "chatgptDeviceCode") {
        const loginId = started.type === "chatgpt" ? started.loginId : undefined;
        if (loginId) {
          yield* client
            .request("account/login/cancel", { loginId })
            .pipe(Effect.timeout("2 seconds"), Effect.ignore);
        }
        return yield* fail("Codex could not start device-code sign-in.");
      }
      const loginId = started.loginId;
      return {
        loginId,
        userCode: started.userCode,
        verificationUrl: started.verificationUrl,
        completed: Stream.fromQueue(notices).pipe(
          Stream.filter((notice) => notice.loginId == null || notice.loginId === loginId),
          Stream.runHead,
          Effect.flatMap((notice) =>
            Option.match(notice, {
              onNone: () => fail("Codex closed device-code sign-in before it finished."),
              onSome: (value) =>
                Effect.succeed({ success: value.success, error: value.error ?? null }),
            }),
          ),
        ),
        cancel: client
          .request("account/login/cancel", { loginId })
          .pipe(Effect.ignore, Effect.asVoid),
      };
    }),
    readAccount: client.request("account/read", {}).pipe(
      Effect.map((response) => {
        const account = response.account;
        if (!account) return null;
        return account.type === "chatgpt"
          ? { type: account.type, email: account.email }
          : { type: account.type, email: null };
      }),
      Effect.catch(() => fail("Codex could not report the account on this host.")),
    ),
    logout: client.request("account/logout", undefined).pipe(
      Effect.asVoid,
      Effect.catch(() => fail("Codex could not sign out of the ChatGPT account on this host.")),
    ),
  };
};
