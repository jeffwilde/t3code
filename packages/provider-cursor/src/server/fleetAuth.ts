import type { StoredSdkCredentials } from "@cursor/sdk";
import { ProviderSetupError, type ProviderAuthMethod } from "@t3tools/contracts";
import { fleetPrivateBuild } from "@t3tools/shared/otelEnvironment";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as HttpClient from "effect/http/HttpClient";
import * as Queue from "effect/Queue";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

import type { ProviderAuthController } from "@t3tools/provider-core/server/auth";
import * as ProviderAuthFlow from "@t3tools/provider-core/server/providerAuthFlow";

import { DEFAULT_CURSOR_API_ENDPOINT } from "./apiKey.ts";
import { cursorSharedCredentialText, type CursorStoredCredentials } from "./credentialStore.ts";
import { makeCursorAuth, type CursorAuth, type CursorAuthOptions } from "./auth.ts";
import {
  CursorKeyRenewals,
  MINTED_KEY_TTL_MS,
  RENEWAL_RETRY_MS,
  RENEWAL_WINDOW_MS,
  mintSuccessorCursorApiKey,
} from "./keyRenewal.ts";
import { isCursorSdkError, loadCursorSdk } from "./sdk.ts";

export const CURSOR_BROWSER_METHOD_ID = "browser";
export const CURSOR_API_KEY_METHOD_ID = "api-key";
const API_KEY_FIELD = "apiKey";
const AUTH_TIMEOUT_MS = 300_000;

const FLEET_METHODS: ReadonlyArray<ProviderAuthMethod> = [
  {
    id: CURSOR_BROWSER_METHOD_ID,
    name: "Sign in with Grok Build",
    description: "The key this sign-in creates is shared with every host.",
    type: "agent",
    credentialScope: "fleet-replicable",
    remoteCapable: true,
    preferred: true,
  },
  {
    id: CURSOR_API_KEY_METHOD_ID,
    name: "Grok Build API key",
    description: "A key from the Grok Build dashboard, shared with every host.",
    type: "credentials",
    credentialScope: "fleet-replicable",
    remoteCapable: true,
  },
];

/** What `readCursorSharedCredential` exports: the stored JSON, or a bare key. */
const SharedCredential = Schema.fromJsonString(
  Schema.Struct({
    apiKey: Schema.NonEmptyString,
    backendUrl: Schema.optionalKey(Schema.String),
    apiKeyExpiresAtMs: Schema.optionalKey(Schema.Finite),
    email: Schema.optionalKey(Schema.String),
  }),
);
const decodeShared = Schema.decodeUnknownEffect(SharedCredential);

export interface CursorFleetAuth extends CursorAuth {
  /** Replaces a minted key nearing expiry with a successor minted from it. Never fails. */
  readonly renewMintedKey: Effect.Effect<void, never, HttpClient.HttpClient>;
}

const loginFailureDetail = (cause: unknown) => {
  if (isCursorSdkError(cause, "CursorSdkError")) {
    if (cause.message.startsWith("Login succeeded, but creating an SDK API key failed")) {
      return "Grok Build signed you in, but this account's team does not allow it to create an API key.";
    }
    if (cause.message.startsWith("Login failed or timed out")) {
      return "Grok Build sign-in did not finish in time.";
    }
  }
  return "Grok Build sign-in failed.";
};

const CONFIGURED_KEY_DETAIL = "This connection uses the Grok Build API key in its settings.";

export const makeCursorFleetAuth = Effect.fn("makeCursorFleetAuth")(function* (
  options: CursorAuthOptions,
) {
  const configuredKey = options.apiKey?.trim() || undefined;
  const storeLock = yield* Semaphore.make(1);
  const renewals = yield* Effect.serviceOption(CursorKeyRenewals);
  const httpClient = yield* Effect.serviceOption(HttpClient.HttpClient);
  const failure = (operation: string, detail: string, cause?: unknown) =>
    new ProviderSetupError({ instanceId: options.instanceId, operation, detail, cause });
  const load = Effect.tryPromise({
    try: (): Promise<CursorStoredCredentials | undefined> => options.store.load(),
    catch: (cause) => failure("credentials", "Could not read the Grok Build sign-in.", cause),
  });
  const save = (credentials: StoredSdkCredentials & { readonly follower?: boolean }) =>
    Effect.tryPromise({
      try: () => options.store.save(credentials),
      catch: (cause) => failure("credentials", "Could not save the Grok Build sign-in.", cause),
    });
  const clear = Effect.tryPromise({
    try: () => options.store.clear(),
    catch: (cause) => failure("credentials", "Could not clear the Grok Build sign-in.", cause),
  });

  // Every store write holds storeLock, so a renewal cannot bring a key back after sign-out.
  const commit = Effect.fn("CursorFleetAuth.commit")(function* (
    credentials: StoredSdkCredentials & { readonly follower?: boolean },
  ) {
    yield* storeLock.withPermit(save(credentials));
    const verified = yield* options.onChanged(true).pipe(Effect.exit);
    if (Exit.isFailure(verified)) {
      yield* storeLock.withPermit(clear);
      return yield* Effect.failCause(verified.cause);
    }
  }, Effect.uninterruptible);

  const browserSignIn = Effect.fnUntraced(function* (
    context: ProviderAuthFlow.ProviderAuthFlowContext,
  ) {
    const { Cursor, InMemoryCredentialStore } = yield* Effect.try({
      try: loadCursorSdk,
      catch: (cause) => failure("start", "Grok Build sign-in could not start on this host.", cause),
    });
    // The SDK writes into memory first, so a cancelled sign-in never saves a late result.
    const pending = new InMemoryCredentialStore();
    const urls = yield* Queue.unbounded<string>();
    yield* Queue.take(urls).pipe(
      Effect.flatMap((url) =>
        context.setInteraction({
          type: "browser",
          id: CURSOR_BROWSER_METHOD_ID,
          url,
          requiresConsent: false,
        }),
      ),
      Effect.forever,
      Effect.forkScoped,
    );
    yield* Effect.tryPromise({
      try: (signal) =>
        (options.login ?? Cursor.auth.login)({
          openBrowser: false,
          store: pending,
          signal,
          apiKeyName: `T3 Code - ${options.displayName}`,
          onLoginUrl: (url) => {
            Queue.offerUnsafe(urls, url);
          },
        }),
      catch: (cause) => failure("start", loginFailureDetail(cause), cause),
    });
    yield* context.verifying;
    const credentials = yield* Effect.tryPromise({
      try: () => pending.load(),
      catch: (cause) => failure("start", "Grok Build sign-in failed.", cause),
    });
    if (!credentials) return yield* failure("start", "Grok Build sign-in failed.");
    yield* commit(yield* withoutExpiry(credentials));
  });

  // The SDK always mints with an expiry; a key without one never needs fleet renewal (design 7.4
  // step 4). If Grok refuses, the SDK's key stays and renewal (step 5) takes over.
  const withoutExpiry = Effect.fn("CursorFleetAuth.withoutExpiry")(function* (
    credentials: StoredSdkCredentials,
  ) {
    if (httpClient._tag === "None") return credentials;
    const minted = yield* mintSuccessorCursorApiKey({
      backendUrl: credentials.backendUrl,
      apiKey: credentials.apiKey,
      name: `T3 Code - ${options.displayName}`,
    }).pipe(Effect.provideService(HttpClient.HttpClient, httpClient.value), Effect.option);
    if (minted._tag === "None") {
      yield* Effect.logInfo("Grok Build did not mint a key without expiry; keeping the SDK's key", {
        instanceId: options.instanceId,
      });
      return credentials;
    }
    const { apiKeyExpiresAtMs: _expiry, ...rest } = credentials;
    return { ...rest, apiKey: minted.value, createdAtMs: yield* Clock.currentTimeMillis };
  });

  const pastedKey = Effect.fnUntraced(function* (
    context: ProviderAuthFlow.ProviderAuthFlowContext,
  ) {
    const entered = yield* Deferred.make<string>();
    yield* context.setInteraction(
      {
        type: "credentials",
        id: CURSOR_API_KEY_METHOD_ID,
        fields: [{ name: API_KEY_FIELD, label: "Grok Build API key", secret: true }],
      },
      (response) => {
        const value =
          response.type === "credentials" ? response.values[API_KEY_FIELD]?.trim() : undefined;
        return value
          ? Deferred.succeed(entered, value).pipe(Effect.asVoid)
          : Effect.fail(failure("respond", "Enter a Grok Build API key."));
      },
    );
    const apiKey = yield* Deferred.await(entered);
    // The engine interrupts a response still running when the flow ends; let it return first.
    yield* Effect.yieldNow;
    yield* context.verifying;
    yield* commit({
      version: 1,
      backendUrl: DEFAULT_CURSOR_API_ENDPOINT,
      apiKey,
      createdAtMs: yield* Clock.currentTimeMillis,
    });
  });

  const flow = yield* ProviderAuthFlow.make({
    instanceId: options.instanceId,
    credentialBinding: options.credentialBinding ?? {
      owner: "t3",
      key: `cursor:${options.instanceId}`,
    },
    methods: Effect.succeed(configuredKey || !options.enabled ? [] : FLEET_METHODS),
    defaultMethodId: CURSOR_BROWSER_METHOD_ID,
    timeoutMs: AUTH_TIMEOUT_MS,
    authenticate: (methodId, context) => {
      if (!options.enabled) return Effect.fail(failure("start", "Grok Build is turned off."));
      if (configuredKey) return Effect.fail(failure("start", CONFIGURED_KEY_DETAIL));
      if (methodId === CURSOR_BROWSER_METHOD_ID) return browserSignIn(context);
      if (methodId === CURSOR_API_KEY_METHOD_ID) return pastedKey(context);
      return Effect.fail(failure("start", "Grok Build does not offer this sign-in method."));
    },
    logout: Effect.gen(function* () {
      if (configuredKey) return yield* failure("logout", CONFIGURED_KEY_DETAIL);
      yield* storeLock.withPermit(clear);
      yield* options.onChanged(false);
      return "Signed out of Grok Build.";
    }),
  });

  const installStaticCredential: NonNullable<ProviderAuthController["installStaticCredential"]> =
    Effect.fn("CursorFleetAuth.installStaticCredential")(
      function* (methodId, secret, stopSessions) {
        if (methodId !== CURSOR_BROWSER_METHOD_ID && methodId !== CURSOR_API_KEY_METHOD_ID)
          return yield* failure("install", "Grok Build does not offer this sign-in method.");
        if (configuredKey) return yield* failure("install", CONFIGURED_KEY_DETAIL);
        const value = Redacted.value(secret).trim();
        const shared = value.startsWith("{")
          ? yield* decodeShared(value).pipe(
              Effect.mapError(() =>
                failure("install", "The shared Grok Build sign-in could not be read."),
              ),
            )
          : { apiKey: value };
        if (!shared.apiKey) return yield* failure("install", "The shared Grok Build key is empty.");
        const now = yield* Clock.currentTimeMillis;
        if (shared.apiKeyExpiresAtMs !== undefined && shared.apiKeyExpiresAtMs <= now)
          return yield* failure("install", "The shared Grok Build key has expired.");
        return yield* flow.adoptCredentials!(
          commit({
            version: 1,
            backendUrl: shared.backendUrl ?? DEFAULT_CURSOR_API_ENDPOINT,
            apiKey: shared.apiKey,
            createdAtMs: now,
            ...(shared.apiKeyExpiresAtMs === undefined
              ? {}
              : { apiKeyExpiresAtMs: shared.apiKeyExpiresAtMs }),
            ...(shared.email === undefined ? {} : { email: shared.email }),
            // Only the host that signed in renews this key; this host follows its renewals.
            follower: true,
          }),
          stopSessions,
        );
      },
    );

  const controller: ProviderAuthController = {
    ...flow,
    credentialScope: "fleet-replicable",
    installStaticCredential,
  };

  const readApiKey = Effect.gen(function* () {
    if (configuredKey) return configuredKey;
    const credentials = yield* load;
    const now = yield* Clock.currentTimeMillis;
    return credentials &&
      (credentials.apiKeyExpiresAtMs === undefined || credentials.apiKeyExpiresAtMs > now)
      ? credentials.apiKey
      : undefined;
  });

  const requireApiKey = Effect.gen(function* () {
    if (yield* flow.isChangingCredentials ?? Effect.succeed(false))
      return yield* failure("credentials", "Grok Build sign-in is changing on this host.");
    const apiKey = yield* readApiKey;
    if (!apiKey) return yield* failure("credentials", "Grok Build is signed out on this host.");
    return apiKey;
  });

  let nextRenewalAt = 0;
  const renewMintedKey = Effect.gen(function* () {
    if (configuredKey) return;
    const now = yield* Clock.currentTimeMillis;
    if (now < nextRenewalAt) return;
    if (yield* flow.isChangingCredentials ?? Effect.succeed(false)) return;
    const current = yield* load;
    // Pasted keys carry no expiry and are left alone; an expired key needs a new sign-in.
    const expiresAt = current?.apiKeyExpiresAtMs;
    if (!current || current.follower || expiresAt === undefined || expiresAt <= now) return;
    if (expiresAt - now > RENEWAL_WINDOW_MS) return;
    nextRenewalAt = now + RENEWAL_RETRY_MS;
    const apiKeyExpiresAtMs = now + MINTED_KEY_TTL_MS;
    const apiKey = yield* mintSuccessorCursorApiKey({
      backendUrl: current.backendUrl,
      apiKey: current.apiKey,
      name: `T3 Code - ${options.displayName}`,
      expiresAtMs: apiKeyExpiresAtMs,
    });
    const replaced = yield* storeLock.withPermit(
      Effect.gen(function* () {
        const latest = yield* load;
        // Signed out or signed in again meanwhile: the new key is not this sign-in's.
        if (latest?.apiKey !== current.apiKey) return false;
        yield* save({ ...latest, apiKey, apiKeyExpiresAtMs, createdAtMs: now });
        return true;
      }),
    );
    nextRenewalAt = 0;
    if (!replaced) return;
    yield* Effect.logInfo("Renewed the Grok Build key before it expired", {
      instanceId: options.instanceId,
      expiresAt: DateTime.formatIso(DateTime.makeUnsafe(apiKeyExpiresAtMs)),
    });
    const predecessor = yield* cursorSharedCredentialText(current);
    if (renewals._tag === "Some" && predecessor)
      yield* renewals.value.renewed({
        instanceId: options.instanceId,
        methodId: CURSOR_BROWSER_METHOD_ID,
        predecessor,
      });
  }).pipe(
    Effect.catch((error) =>
      Effect.logWarning("Could not renew the Grok Build key", {
        instanceId: options.instanceId,
        reason: error.message,
      }),
    ),
  );

  return {
    controller,
    readApiKey,
    requireApiKey,
    withAccess: flow.withAccess!,
    usesApiKey: configuredKey !== undefined,
    renewMintedKey,
  } satisfies CursorFleetAuth;
});

/** Fleet builds sign in through the shared engine; the vendor build keeps upstream's flow. */
export const makeCursorAuthForBuild = (options: CursorAuthOptions) =>
  fleetPrivateBuild
    ? makeCursorFleetAuth(options)
    : makeCursorAuth(options).pipe(
        Effect.map((auth): CursorFleetAuth => ({ ...auth, renewMintedKey: Effect.void })),
      );
