import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { ProviderInstanceId, type ProviderAuthState } from "@t3tools/contracts";
import type { ServerProviderDraft } from "@t3tools/provider-core/server/snapshotProbe";
import type { ProviderAuthController } from "@t3tools/provider-core/server/auth";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";

import {
  makeCodexDeviceCodeAuth,
  offerNativeCodexDeviceCode,
  type CodexDeviceCodeConnection,
  type CodexDeviceCodeLogin,
} from "./CodexDeviceCodeAuth.ts";

const instanceId = ProviderInstanceId.make("codex-device-test");
const layer = Layer.mergeAll(NodeServices.layer, NodeCrypto.layer);

interface Calls {
  begins: number;
  cancels: string[];
  reads: number;
  account: { readonly type: string; readonly email: string | null } | null;
  verificationUrl: string;
  userCode: string;
}

const makeHarness = (patch?: { readonly verificationUrl?: string; readonly userCode?: string }) =>
  Effect.gen(function* () {
    const calls: Calls = {
      begins: 0,
      cancels: [],
      reads: 0,
      account: { type: "chatgpt", email: "ada@example.com" },
      verificationUrl: patch?.verificationUrl ?? "https://auth.openai.com/codex/device",
      userCode: patch?.userCode ?? "ABCD-EFGH",
    };
    const pending = new Map<
      string,
      Deferred.Deferred<{ readonly success: boolean; readonly error: string | null }>
    >();
    const connection: CodexDeviceCodeConnection = {
      begin: Effect.gen(function* () {
        calls.begins += 1;
        const loginId = `login-${calls.begins}`;
        const done = yield* Deferred.make<{
          readonly success: boolean;
          readonly error: string | null;
        }>();
        pending.set(loginId, done);
        const login: CodexDeviceCodeLogin = {
          loginId,
          userCode: calls.userCode,
          verificationUrl: calls.verificationUrl,
          completed: Deferred.await(done),
          cancel: Effect.sync(() => {
            calls.cancels.push(loginId);
          }),
        };
        return login;
      }),
      readAccount: Effect.sync(() => {
        calls.reads += 1;
        return calls.account;
      }),
      logout: Effect.void,
    };
    const finish = (
      loginId: string,
      result: { readonly success: boolean; readonly error: string | null },
    ) => {
      const done = pending.get(loginId);
      return done ? Deferred.succeed(done, result).pipe(Effect.asVoid) : Effect.void;
    };
    return { connection, calls, finish };
  });

const waitFor = (controller: ProviderAuthController, phase: ProviderAuthState["phase"]) =>
  controller.subscribe("owner").pipe(
    Stream.filter((state) => state.phase === phase),
    Stream.runHead,
    Effect.map(Option.getOrThrow),
  );

const start = (connection: CodexDeviceCodeConnection, timeoutMs?: number) =>
  makeCodexDeviceCodeAuth({
    instanceId,
    connect: Effect.succeed(connection),
    ...(timeoutMs === undefined ? {} : { timeoutMs }),
  });

it.live("finishes only after the selected host reports the ChatGPT account", () =>
  Effect.gen(function* () {
    const harness = yield* makeHarness();
    const controller = yield* start(harness.connection);
    yield* controller.start("owner");
    const waiting = yield* waitFor(controller, "waiting");
    assert.equal(waiting.interaction?.type, "deviceCode");
    if (waiting.interaction?.type === "deviceCode") {
      assert.equal(waiting.interaction.url, "https://auth.openai.com/codex/device");
      assert.equal(waiting.interaction.userCode, "ABCD-EFGH");
    }
    assert.equal(JSON.stringify(waiting).includes("accessToken"), false);
    assert.equal(JSON.stringify(waiting).includes("access_token"), false);
    assert.equal(JSON.stringify(waiting).includes("ada@example.com"), false);
    yield* harness.finish("login-1", { success: true, error: null });
    const done = yield* waitFor(controller, "succeeded");
    assert.equal(harness.calls.reads, 1);
    assert.equal(harness.calls.begins, 1);
    assert.equal(done.message, "Sign-in complete.");
    assert.equal(JSON.stringify(done).includes("ada@example.com"), false);
    assert.equal(JSON.stringify(done).includes("accessToken"), false);
  }).pipe(Effect.scoped, Effect.provide(layer)),
);

it.live("does not treat an API key as the ChatGPT account", () =>
  Effect.gen(function* () {
    const harness = yield* makeHarness();
    harness.calls.account = { type: "apiKey", email: "ada@example.com" };
    const controller = yield* start(harness.connection);
    yield* controller.start("owner");
    yield* waitFor(controller, "waiting");
    yield* harness.finish("login-1", { success: true, error: null });
    const failed = yield* waitFor(controller, "failed");
    assert.equal(harness.calls.reads, 1);
    assert.equal(
      failed.message,
      "The selected host did not report a ChatGPT account after device-code sign-in.",
    );
    assert.equal(JSON.stringify(failed).includes("ada@example.com"), false);
  }).pipe(Effect.scoped, Effect.provide(layer)),
);

it.live("cancels the host login and does not read the account", () =>
  Effect.gen(function* () {
    const harness = yield* makeHarness();
    const controller = yield* start(harness.connection);
    const started = yield* controller.start("owner");
    yield* waitFor(controller, "waiting");
    const cancelled = yield* controller.cancel("owner", started.flowId!);
    assert.equal(cancelled.phase, "cancelled");
    assert.equal(cancelled.message, "Sign-in cancelled.");
    assert.deepEqual(harness.calls.cancels, ["login-1"]);
    assert.equal(harness.calls.reads, 0);
  }).pipe(Effect.scoped, Effect.provide(layer)),
);

it.live("expires a device-code login that nobody finishes", () =>
  Effect.gen(function* () {
    const harness = yield* makeHarness();
    const controller = yield* start(harness.connection, 1000);
    yield* controller.start("owner");
    yield* waitFor(controller, "waiting");
    const failed = yield* waitFor(controller, "failed");
    assert.equal(failed.message, "Sign-in expired. Start again.");
    assert.deepEqual(harness.calls.cancels, ["login-1"]);
    assert.equal(harness.calls.reads, 0);
  }).pipe(Effect.scoped, Effect.provide(layer)),
);

it.live("starts a new device-code login after cancellation", () =>
  Effect.gen(function* () {
    const harness = yield* makeHarness();
    const controller = yield* start(harness.connection);
    const first = yield* controller.start("owner");
    yield* waitFor(controller, "waiting");
    yield* controller.cancel("owner", first.flowId!);
    yield* waitFor(controller, "cancelled");
    yield* controller.start("owner");
    yield* waitFor(controller, "waiting");
    yield* harness.finish("login-2", { success: true, error: null });
    const done = yield* waitFor(controller, "succeeded");
    assert.equal(harness.calls.begins, 2);
    assert.equal(done.phase, "succeeded");
  }).pipe(Effect.scoped, Effect.provide(layer)),
);

it.live("rejects a device-code page that is not https", () =>
  Effect.gen(function* () {
    const harness = yield* makeHarness({ verificationUrl: "http://auth.openai.com/codex/device" });
    const controller = yield* start(harness.connection);
    yield* controller.start("owner");
    const failed = yield* waitFor(controller, "failed");
    assert.equal(failed.message, "Codex did not provide a device-code sign-in page. Start again.");
    assert.equal(JSON.stringify(failed).includes("http://auth.openai.com"), false);
    assert.deepEqual(harness.calls.cancels, ["login-1"]);
    assert.equal(harness.calls.reads, 0);
  }).pipe(Effect.scoped, Effect.provide(layer)),
);

it.live("reports an expired provider login", () =>
  Effect.gen(function* () {
    const harness = yield* makeHarness();
    const controller = yield* start(harness.connection);
    yield* controller.start("owner");
    yield* waitFor(controller, "waiting");
    yield* harness.finish("login-1", { success: false, error: "device code expired" });
    const failed = yield* waitFor(controller, "failed");
    assert.equal(failed.message, "Sign-in expired. Start again.");
    assert.equal(harness.calls.reads, 0);
  }).pipe(Effect.scoped, Effect.provide(layer)),
);

it.live("does not start a method the host did not advertise", () =>
  Effect.gen(function* () {
    const harness = yield* makeHarness();
    const controller = yield* start(harness.connection);
    yield* controller.start("owner", Effect.void, "chatgpt");
    const failed = yield* waitFor(controller, "failed");
    assert.equal(failed.message, "The provider did not advertise this sign-in method.");
    assert.equal(harness.calls.begins, 0);
  }).pipe(Effect.scoped, Effect.provide(layer)),
);

const providerDraft = (input: {
  readonly installed?: boolean;
  readonly type?: string;
}): ServerProviderDraft =>
  ({
    installed: input.installed ?? true,
    auth: {
      status: input.type ? "authenticated" : "unauthenticated",
      ...(input.type ? { type: input.type } : {}),
    },
    setup: { canAuthenticate: false, canInstall: false },
  }) as ServerProviderDraft;

it.live("offers device code only for an installed native Codex without an API key", () =>
  Effect.sync(() => {
    const signedOut = offerNativeCodexDeviceCode(providerDraft({}));
    assert.equal(signedOut.setup?.canAuthenticate, true);
    assert.equal(signedOut.auth.canLogout, false);
    const chatgpt = offerNativeCodexDeviceCode(providerDraft({ type: "chatgpt" }));
    assert.equal(chatgpt.setup?.canAuthenticate, true);
    assert.equal(chatgpt.auth.canLogout, true);
    const apiKey = offerNativeCodexDeviceCode(providerDraft({ type: "apiKey" }));
    assert.equal(apiKey.setup?.canAuthenticate, false);
    assert.equal(apiKey.auth.canLogout, undefined);
    const bedrock = offerNativeCodexDeviceCode(providerDraft({ type: "amazonBedrock" }));
    assert.equal(bedrock.setup?.canAuthenticate, false);
    const missing = offerNativeCodexDeviceCode(providerDraft({ installed: false }));
    assert.equal(missing.setup?.canAuthenticate, false);
  }),
);
