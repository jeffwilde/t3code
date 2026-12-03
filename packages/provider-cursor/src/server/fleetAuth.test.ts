import type { SdkLoginOptions, StoredSdkCredentials } from "@cursor/sdk";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { ProviderInstanceId, type ProviderAuthState } from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Stream from "effect/Stream";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as TestClock from "effect/testing/TestClock";

import * as TestProviderHost from "@t3tools/provider-testing/TestProviderHost";

import { makeCursorCredentialStore, readCursorSharedCredential } from "./credentialStore.ts";
import {
  CURSOR_API_KEY_METHOD_ID,
  CURSOR_BROWSER_METHOD_ID,
  makeCursorFleetAuth,
} from "./fleetAuth.ts";
import {
  CursorKeyRenewals,
  MINTED_KEY_TTL_MS,
  RENEWAL_RETRY_MS,
  RENEWAL_WINDOW_MS,
  type CursorKeyRenewedEvent,
} from "./keyRenewal.ts";
import type { CursorAuthOptions } from "./auth.ts";

const owner = "owner-client";
const DAY = 24 * 60 * 60 * 1000;
const authorizationUrl = "https://cursor.com/loginDeepControl?challenge=test-challenge";

const makeHarness = Effect.fn("makeCursorFleetAuthHarness")(function* (
  name: string,
  overrides: Partial<CursorAuthOptions> = {},
) {
  const instanceId = ProviderInstanceId.make(name);
  const { store, binding } = yield* makeCursorCredentialStore(instanceId);
  const complete = Promise.withResolvers<void>();
  const changes: boolean[] = [];
  let loginOptions: SdkLoginOptions | undefined;
  const auth = yield* makeCursorFleetAuth({
    instanceId,
    displayName: name,
    enabled: true,
    store,
    credentialBinding: binding,
    onChanged: (signedIn) =>
      Effect.sync(() => {
        changes.push(signedIn);
      }),
    login: async (options) => {
      loginOptions = options;
      options.onLoginUrl?.(authorizationUrl);
      await complete.promise;
      await options.store?.save({
        version: 1,
        backendUrl: "https://api2.cursor.sh",
        apiKey: "test-only-minted-key",
        createdAtMs: 0,
        apiKeyExpiresAtMs: MINTED_KEY_TTL_MS,
        email: "grok@example.com",
      });
      return {
        apiKey: "test-only-minted-key",
        apiKeyExpiresAtMs: MINTED_KEY_TTL_MS,
        email: "grok@example.com",
      };
    },
    ...overrides,
  });
  return {
    instanceId,
    auth,
    store,
    changes,
    complete,
    loginOptions: () => loginOptions,
  };
});

type Harness = Effect.Success<ReturnType<typeof makeHarness>>;
const waitFor = (harness: Harness, predicate: (state: ProviderAuthState) => boolean) =>
  harness.auth.controller
    .subscribe(owner)
    .pipe(Stream.filter(predicate), Stream.runHead, Effect.map(Option.getOrThrow));
const stored = (harness: Harness) => Effect.promise(() => harness.store.load());

const forbidden = /CURSOR_API_KEY|server logs|Upgrade|team admin|environment/;

it.layer(
  Layer.mergeAll(
    Layer.provideMerge(TestProviderHost.layer(), NodeServices.layer),
    NodeCrypto.layer,
  ),
)("CursorFleetAuth", (it) => {
  it.effect("advertises both methods as fleet-replicable, browser first", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness("grok-scopes");
      const state = yield* waitFor(harness, (state) => (state.methods?.length ?? 0) > 0);
      expect(
        state.methods?.map((method) => [
          method.id,
          method.type,
          method.credentialScope,
          method.remoteCapable,
          method.preferred,
        ]),
      ).toEqual([
        [CURSOR_BROWSER_METHOD_ID, "agent", "fleet-replicable", true, true],
        [CURSOR_API_KEY_METHOD_ID, "credentials", "fleet-replicable", true, undefined],
      ]);
      expect(harness.auth.controller.credentialScope).toBe("fleet-replicable");
    }),
  );

  it.effect("runs browser sign-in through the engine and saves the minted key", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness("grok-browser");
      let stopped = false;
      yield* harness.auth.controller.start(
        owner,
        Effect.sync(() => {
          stopped = true;
        }),
        CURSOR_BROWSER_METHOD_ID,
      );
      const waiting = yield* waitFor(harness, (state) => state.interaction?.type === "browser");
      expect(waiting.authorizationUrl).toBe(authorizationUrl);
      expect(harness.loginOptions()?.openBrowser).toBe(false);
      harness.complete.resolve();
      const done = yield* waitFor(harness, (state) => state.phase === "succeeded");
      expect(done.interaction).toBeNull();
      expect(stopped).toBe(true);
      expect((yield* stored(harness))?.apiKey).toBe("test-only-minted-key");
      expect(harness.changes).toEqual([true]);
      expect(yield* harness.auth.requireApiKey).toBe("test-only-minted-key");
    }),
  );

  it.effect("replaces the SDK's expiring key with one that does not expire", () =>
    Effect.gen(function* () {
      const calls: string[] = [];
      const harness = yield* makeHarness("grok-no-expiry").pipe(
        Effect.provideService(
          HttpClient.HttpClient,
          fakeBackend(calls, { exchange: 200, create: 200 }),
        ),
      );
      yield* harness.auth.controller.start(owner, Effect.void, CURSOR_BROWSER_METHOD_ID);
      yield* waitFor(harness, (state) => state.interaction?.type === "browser");
      harness.complete.resolve();
      yield* waitFor(harness, (state) => state.phase === "succeeded");
      const saved = yield* stored(harness);
      expect(saved?.apiKey).toBe("test-only-successor-key");
      expect(saved?.apiKeyExpiresAtMs).toBeUndefined();
      expect(saved?.email).toBe("grok@example.com");
      expect(calls).toHaveLength(2);
    }),
  );

  it.effect("keeps the SDK's key when Grok refuses a key without expiry", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness("grok-expiry-kept").pipe(
        Effect.provideService(
          HttpClient.HttpClient,
          fakeBackend([], { exchange: 200, create: 400 }),
        ),
      );
      yield* harness.auth.controller.start(owner, Effect.void, CURSOR_BROWSER_METHOD_ID);
      yield* waitFor(harness, (state) => state.interaction?.type === "browser");
      harness.complete.resolve();
      yield* waitFor(harness, (state) => state.phase === "succeeded");
      const saved = yield* stored(harness);
      expect(saved?.apiKey).toBe("test-only-minted-key");
      expect(saved?.apiKeyExpiresAtMs).toBe(MINTED_KEY_TTL_MS);
    }),
  );

  it.effect("saves nothing when browser sign-in is cancelled", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness("grok-cancel");
      yield* harness.auth.controller.start(owner, Effect.void, CURSOR_BROWSER_METHOD_ID);
      const waiting = yield* waitFor(harness, (state) => state.interaction?.type === "browser");
      yield* harness.auth.controller.cancel(owner, waiting.flowId!);
      harness.complete.resolve();
      expect(yield* stored(harness)).toBeUndefined();
      expect(harness.changes).toEqual([]);
    }),
  );

  it.effect("takes a pasted key through a credentials interaction, without expiry", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness("grok-paste");
      yield* harness.auth.controller.start(owner, Effect.void, CURSOR_API_KEY_METHOD_ID);
      const waiting = yield* waitFor(harness, (state) => state.interaction?.type === "credentials");
      const respond = (apiKey: string) =>
        harness.auth.controller.respond!(owner, {
          instanceId: harness.instanceId,
          flowId: waiting.flowId!,
          interactionId: CURSOR_API_KEY_METHOD_ID,
          response: { type: "credentials", values: { apiKey } },
        });
      expect(Exit.isFailure(yield* Effect.exit(respond("  ")))).toBe(true);
      yield* respond(" test-only-pasted-key ");
      yield* waitFor(harness, (state) => state.phase === "succeeded");
      const saved = yield* stored(harness);
      expect(saved?.apiKey).toBe("test-only-pasted-key");
      expect(saved?.apiKeyExpiresAtMs).toBeUndefined();
    }),
  );

  it.effect("offers no method and neutral text when the settings hold a key", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness("grok-configured", { apiKey: "test-only-settings-key" });
      const state = yield* waitFor(harness, (state) => state.methods !== undefined);
      expect(state.methods).toEqual([]);
      expect(harness.auth.usesApiKey).toBe(true);
      expect(yield* harness.auth.requireApiKey).toBe("test-only-settings-key");
      const started = yield* harness.auth.controller
        .start(owner, Effect.void, CURSOR_BROWSER_METHOD_ID)
        .pipe(Effect.flatMap(() => waitFor(harness, (state) => state.phase === "failed")));
      expect(started.message).not.toMatch(forbidden);
      const logout = yield* Effect.exit(harness.auth.controller.logout(Effect.void));
      expect(Exit.isFailure(logout)).toBe(true);
      expect(String(logout)).not.toMatch(forbidden);
    }),
  );

  it.effect("signs out by clearing the key", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness("grok-logout");
      yield* harness.auth.controller.installStaticCredential!(
        CURSOR_API_KEY_METHOD_ID,
        Redacted.make("test-only-pasted-key"),
        Effect.void,
      );
      const state = yield* harness.auth.controller.logout(Effect.void);
      expect(state.message).toBe("Signed out of Grok Build.");
      expect(yield* stored(harness)).toBeUndefined();
      expect(harness.changes).toEqual([true, false]);
    }),
  );

  it.effect("carries one host's minted key, with its expiry, to another host", () =>
    Effect.gen(function* () {
      const first = yield* makeHarness("grok-host-one");
      yield* first.auth.controller.start(owner, Effect.void, CURSOR_BROWSER_METHOD_ID);
      yield* waitFor(first, (state) => state.interaction?.type === "browser");
      first.complete.resolve();
      yield* waitFor(first, (state) => state.phase === "succeeded");

      const shared = yield* readCursorSharedCredential(first.instanceId);
      expect(shared).toBeDefined();
      expect(String(shared)).not.toContain("test-only-minted-key");

      const second = yield* makeHarness("grok-host-two");
      let stopped = false;
      const state = yield* second.auth.controller.installStaticCredential!(
        CURSOR_BROWSER_METHOD_ID,
        shared!,
        Effect.sync(() => {
          stopped = true;
        }),
      );
      expect(state.phase).toBe("succeeded");
      expect(stopped).toBe(true);
      const saved = yield* stored(second);
      expect(saved?.apiKey).toBe("test-only-minted-key");
      expect(saved?.apiKeyExpiresAtMs).toBe(MINTED_KEY_TTL_MS);
      expect(saved?.email).toBe("grok@example.com");
      expect(second.changes).toEqual([true]);
      // Every holder exports the same text, so the fleet's fingerprint matches on any member.
      const again = yield* readCursorSharedCredential(second.instanceId);
      expect(Redacted.value(again!)).toBe(Redacted.value(shared!));
    }),
  );

  it.effect("refuses an expired or unreadable shared key", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness("grok-refuse");
      const expired = JSON.stringify({
        apiKey: "test-only-old",
        apiKeyExpiresAtMs: (yield* Clock.currentTimeMillis) - 1,
      });
      for (const secret of [expired, "{not json"]) {
        const result = yield* Effect.exit(
          harness.auth.controller.installStaticCredential!(
            CURSOR_BROWSER_METHOD_ID,
            Redacted.make(secret),
            Effect.void,
          ),
        );
        expect(Exit.isFailure(result)).toBe(true);
      }
      expect(yield* stored(harness)).toBeUndefined();
    }),
  );

  it.effect("clears an installed key the provider check rejects", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness("grok-reject", {
        onChanged: () => Effect.fail(undefined as never),
      });
      const result = yield* Effect.exit(
        harness.auth.controller.installStaticCredential!(
          CURSOR_API_KEY_METHOD_ID,
          Redacted.make("test-only-rejected"),
          Effect.void,
        ),
      );
      expect(Exit.isFailure(result)).toBe(true);
      expect(yield* stored(harness)).toBeUndefined();
    }),
  );
});

const save = (harness: Harness, credentials: Partial<StoredSdkCredentials>) =>
  Effect.promise(() =>
    harness.store.save({
      version: 1,
      backendUrl: "https://api2.cursor.sh",
      apiKey: "test-only-current-key",
      createdAtMs: 0,
      ...credentials,
    }),
  );

const fakeBackend = (calls: string[], status: { exchange: number; create: number }) =>
  HttpClient.make((request) => {
    calls.push(request.url);
    const create = request.url.endsWith("/CreateUserApiKey");
    const body = create
      ? { apiKey: "test-only-successor-key" }
      : { accessToken: "test-only-token" };
    return Effect.succeed(
      HttpClientResponse.fromWeb(
        request,
        Response.json(body, { status: create ? status.create : status.exchange }),
      ),
    );
  });

it.layer(
  Layer.mergeAll(
    Layer.provideMerge(TestProviderHost.layer(), NodeServices.layer),
    NodeCrypto.layer,
  ),
)("CursorFleetAuth key renewal", (it) => {
  it.effect("renews a minted key inside the renewal window, and only then", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness("grok-renew");
      const calls: string[] = [];
      const renew = harness.auth.renewMintedKey.pipe(
        Effect.provideService(
          HttpClient.HttpClient,
          fakeBackend(calls, { exchange: 200, create: 200 }),
        ),
      );
      const start = yield* Clock.currentTimeMillis;
      yield* save(harness, { apiKeyExpiresAtMs: start + RENEWAL_WINDOW_MS + DAY });
      yield* renew;
      expect(calls).toEqual([]);
      yield* TestClock.adjust(2 * DAY);
      yield* renew;
      expect(calls).toHaveLength(2);
      const saved = yield* stored(harness);
      expect(saved?.apiKey).toBe("test-only-successor-key");
      expect(saved?.apiKeyExpiresAtMs).toBe(start + 2 * DAY + MINTED_KEY_TTL_MS);
    }),
  );

  it.effect("never renews a pasted key or an expired one", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness("grok-no-renew");
      const calls: string[] = [];
      const renew = harness.auth.renewMintedKey.pipe(
        Effect.provideService(
          HttpClient.HttpClient,
          fakeBackend(calls, { exchange: 200, create: 200 }),
        ),
      );
      yield* save(harness, {});
      yield* renew;
      yield* save(harness, { apiKeyExpiresAtMs: (yield* Clock.currentTimeMillis) - 1 });
      yield* renew;
      expect(calls).toEqual([]);
    }),
  );

  it.effect("backs off after a refused renewal and keeps the current key", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness("grok-refused");
      const calls: string[] = [];
      const renew = harness.auth.renewMintedKey.pipe(
        Effect.provideService(
          HttpClient.HttpClient,
          fakeBackend(calls, { exchange: 200, create: 403 }),
        ),
      );
      yield* save(harness, { apiKeyExpiresAtMs: (yield* Clock.currentTimeMillis) + DAY });
      yield* renew;
      yield* renew;
      expect(calls).toHaveLength(2);
      expect((yield* stored(harness))?.apiKey).toBe("test-only-current-key");
      yield* TestClock.adjust(RENEWAL_RETRY_MS - 1000);
      yield* renew;
      expect(calls).toHaveLength(2);
      yield* TestClock.adjust(1000);
      yield* renew;
      expect(calls).toHaveLength(4);
    }),
  );

  it.effect("does not bring a key back after sign-out", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness("grok-renew-logout");
      yield* save(harness, { apiKeyExpiresAtMs: (yield* Clock.currentTimeMillis) + DAY });
      const client = HttpClient.make((request) =>
        Effect.gen(function* () {
          if (request.url.endsWith("/CreateUserApiKey")) {
            yield* harness.auth.controller.logout(Effect.void);
            return HttpClientResponse.fromWeb(
              request,
              Response.json({ apiKey: "test-only-successor-key" }),
            );
          }
          return HttpClientResponse.fromWeb(request, Response.json({ accessToken: "t" }));
        }).pipe(Effect.orDie),
      );
      yield* harness.auth.renewMintedKey.pipe(Effect.provideService(HttpClient.HttpClient, client));
      expect(yield* stored(harness)).toBeUndefined();
    }),
  );
  it.effect("tells the fleet after the sign-in host renews, with the replaced key's text", () =>
    Effect.gen(function* () {
      const events: CursorKeyRenewedEvent[] = [];
      const harness = yield* makeHarness("grok-renewer").pipe(
        Effect.provideService(CursorKeyRenewals, {
          renewed: (event) =>
            Effect.sync(() => {
              events.push(event);
            }),
        }),
      );
      yield* save(harness, { apiKeyExpiresAtMs: (yield* Clock.currentTimeMillis) + DAY });
      const before = yield* readCursorSharedCredential(harness.instanceId);
      yield* harness.auth.renewMintedKey.pipe(
        Effect.provideService(
          HttpClient.HttpClient,
          fakeBackend([], { exchange: 200, create: 200 }),
        ),
      );
      expect(events.map((event) => [event.instanceId, event.methodId])).toEqual([
        [harness.instanceId, CURSOR_BROWSER_METHOD_ID],
      ]);
      expect(Redacted.value(events[0]!.predecessor)).toBe(Redacted.value(before!));
      expect((yield* stored(harness))?.apiKey).toBe("test-only-successor-key");
    }),
  );

  it.effect("never renews a key installed from another host", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness("grok-follower");
      const calls: string[] = [];
      const expiring = JSON.stringify({
        apiKey: "test-only-installed-key",
        apiKeyExpiresAtMs: (yield* Clock.currentTimeMillis) + DAY,
      });
      yield* harness.auth.controller.installStaticCredential!(
        CURSOR_BROWSER_METHOD_ID,
        Redacted.make(expiring),
        Effect.void,
      );
      yield* harness.auth.renewMintedKey.pipe(
        Effect.provideService(
          HttpClient.HttpClient,
          fakeBackend(calls, { exchange: 200, create: 200 }),
        ),
      );
      expect(calls).toEqual([]);
      expect((yield* stored(harness))?.apiKey).toBe("test-only-installed-key");
      // The follower still exports the key, without its marker.
      const shared = yield* readCursorSharedCredential(harness.instanceId);
      expect(Redacted.value(shared!)).not.toContain("follower");
    }),
  );
});
