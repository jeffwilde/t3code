import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { ProviderInstanceId, type ProviderAuthState } from "@t3tools/contracts";
import * as NodeURL from "node:url";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Stream from "effect/Stream";

import { readMistralSharedVibeKey } from "./sharing.ts";
import { memoryStudioKeyStore } from "./testing/memoryStudioKeyStore.ts";
import { VIBE_DELEGATED_AUTH_METHOD } from "./vibeAuthContract.ts";
import { writeVibeKey } from "./vibeKeyStore.ts";
import { STUDIO_API_KEY_METHOD, makeVibeSubscriptionAuth } from "./vibeSignIn.ts";

const FIXTURE = NodeURL.fileURLToPath(
  new URL("./fixtures/vibe-acp-turn-fixture.mjs", import.meta.url),
);
const KEY = "test-only-mistral-key-0001";
const owner = "owner";

const openAuth = Effect.fn("openMistralAuth")(function* (
  studio: ReturnType<typeof memoryStudioKeyStore>,
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const home = yield* fileSystem.makeTempDirectoryScoped();
  const changes: number[] = [];
  const auth = yield* makeVibeSubscriptionAuth({
    instanceId: ProviderInstanceId.make("mistral"),
    command: FIXTURE,
    environment: {},
    onChanged: Effect.sync(() => {
      changes.push(1);
    }),
    studio,
    vibeHome: { environment: {}, homeDirectory: home },
  });
  return { auth, home, changes };
});

const waitFor = (
  auth: { readonly subscribe: (owner: string) => Stream.Stream<ProviderAuthState> },
  predicate: (state: ProviderAuthState) => boolean,
) =>
  auth
    .subscribe(owner)
    .pipe(Stream.filter(predicate), Stream.runHead, Effect.map(Option.getOrThrow));

it.layer(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))("Mistral sign-in", (it) => {
  it.effect("advertises the Vibe and Studio methods with their scopes", () =>
    Effect.gen(function* () {
      const { auth } = yield* openAuth(memoryStudioKeyStore());
      const state = yield* waitFor(auth, (state) => (state.methods?.length ?? 0) > 0);
      assert.deepEqual(
        state.methods?.map((method) => [
          method.id,
          method.type,
          method.credentialScope,
          method.remoteCapable,
          method.preferred,
          method.canRemove,
        ]),
        [
          [VIBE_DELEGATED_AUTH_METHOD, "agent", "fleet-replicable", true, true, undefined],
          [STUDIO_API_KEY_METHOD, "credentials", "fleet-replicable", true, undefined, false],
        ],
      );
      assert.equal(auth.credentialScope, "fleet-replicable");
      const configured = yield* openAuth(memoryStudioKeyStore(KEY, true));
      const only = yield* waitFor(configured.auth, (state) => (state.methods?.length ?? 0) > 0);
      assert.deepEqual(
        only.methods?.map((method) => method.id),
        [VIBE_DELEGATED_AUTH_METHOD],
      );
    }),
  );

  it.effect("takes a Studio key through a credentials interaction and can remove it", () =>
    Effect.gen(function* () {
      const studio = memoryStudioKeyStore();
      const { auth, changes } = yield* openAuth(studio);
      yield* auth.start(owner, Effect.void, STUDIO_API_KEY_METHOD);
      const waiting = yield* waitFor(auth, (state) => state.interaction?.type === "credentials");
      const respond = (apiKey: string) =>
        auth.respond!(owner, {
          instanceId: ProviderInstanceId.make("mistral"),
          flowId: waiting.flowId!,
          interactionId: STUDIO_API_KEY_METHOD,
          response: { type: "credentials", values: { apiKey } },
        });
      assert.isTrue(Exit.isFailure(yield* Effect.exit(respond("short"))));
      yield* respond(` ${KEY} `);
      const done = yield* waitFor(auth, (state) => state.phase === "succeeded");
      assert.equal(studio.current(), KEY);
      assert.deepEqual(changes, [1]);
      assert.isTrue(
        done.methods?.find((method) => method.id === STUDIO_API_KEY_METHOD)?.canRemove ?? false,
      );
      yield* auth.removeMethod!(STUDIO_API_KEY_METHOD);
      assert.isUndefined(studio.current());
    }),
  );

  it.effect("carries one host's Vibe and Studio keys to another host", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const first = yield* fileSystem.makeTempDirectoryScoped();
      yield* writeVibeKey({ environment: {}, homeDirectory: first }, KEY);
      const shared = yield* readMistralSharedVibeKey({
        environment: {},
        homeDirectory: first,
        platform: "linux",
      });
      assert.isDefined(shared);

      const studio = memoryStudioKeyStore();
      const second = yield* openAuth(studio);
      let stopped = 0;
      const stopSessions = Effect.sync(() => {
        stopped += 1;
      });
      const installed = yield* second.auth.installStaticCredential!(
        VIBE_DELEGATED_AUTH_METHOD,
        shared!,
        stopSessions,
      );
      assert.equal(installed.phase, "succeeded");
      assert.include(
        yield* fileSystem.readFileString(`${second.home}/.vibe/.env`),
        `MISTRAL_API_KEY='${KEY}'`,
      );
      yield* second.auth.installStaticCredential!(
        STUDIO_API_KEY_METHOD,
        Redacted.make(KEY),
        stopSessions,
      );
      assert.equal(studio.current(), KEY);
      assert.equal(stopped, 2);
      assert.deepEqual(second.changes, [1, 1]);
    }),
  );

  it.effect("refuses an unreadable key or one the settings already fix", () =>
    Effect.gen(function* () {
      const { auth } = yield* openAuth(memoryStudioKeyStore(KEY, true));
      for (const [methodId, key] of [
        [VIBE_DELEGATED_AUTH_METHOD, "bad key\nINJECT=1"],
        [STUDIO_API_KEY_METHOD, KEY],
      ] as const) {
        const result = yield* Effect.exit(
          auth.installStaticCredential!(methodId, Redacted.make(key), Effect.void),
        );
        assert.isTrue(Exit.isFailure(result));
      }
    }),
  );
});
