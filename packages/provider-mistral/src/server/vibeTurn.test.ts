import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { ProviderInstanceId, type ProviderAuthState } from "@t3tools/contracts";
import { assert, describe, it } from "@effect/vitest";
import * as NodeOS from "node:os";
import { fileURLToPath } from "node:url";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

import * as AcpSessionRuntime from "@t3tools/provider-acp/server/AcpSessionRuntime";

import {
  VIBE_CLIENT_CAPABILITIES_META,
  VIBE_SIGN_IN_CANCELLED,
  VIBE_SIGN_IN_EXPIRED,
  vibeRuntimeEnvironment,
} from "./vibeAuthContract.ts";
import { memoryStudioKeyStore } from "./testing/memoryStudioKeyStore.ts";
import { makeVibeSubscriptionAuth } from "./vibeSignIn.ts";

const FIXTURE = fileURLToPath(new URL("./fixtures/vibe-acp-turn-fixture.mjs", import.meta.url));
const INSTANCE = ProviderInstanceId.make("mistral");

interface FixtureReport {
  readonly apiKeyPresent: boolean;
  readonly methods: ReadonlyArray<string>;
  readonly clientMeta: unknown;
  readonly cancelled: boolean;
  readonly raw: ReadonlyArray<string>;
}

function readReport(path: string) {
  return Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    return JSON.parse(yield* fs.readFileString(path)) as FixtureReport;
  });
}

function childEnvironment(mode: string, reportPath: string): NodeJS.ProcessEnv {
  return vibeRuntimeEnvironment({
    PATH: process.env.PATH,
    HOME: NodeOS.tmpdir(),
    VIBE_FIXTURE_MODE: mode,
    VIBE_FIXTURE_REPORT: reportPath,
    MISTRAL_API_KEY: "fixture-not-a-real-key",
  });
}

const runtimeLayer = Layer.mergeAll(NodeServices.layer, NodeCrypto.layer);

let reportSequence = 0;

function reportFile(name: string): string {
  reportSequence += 1;
  return `${NodeOS.tmpdir()}/vibe-fixture-${name}-${process.pid}-${reportSequence}.json`;
}

function openRuntime(report: string, mode: string, resumeSessionId?: string) {
  return Effect.gen(function* () {
    const context = yield* Layer.build(
      AcpSessionRuntime.layer({
        spawn: {
          command: FIXTURE,
          args: [],
          cwd: NodeOS.tmpdir(),
          env: childEnvironment(mode, report),
        },
        cwd: NodeOS.tmpdir(),
        authenticateOnAuthRequired: false,
        cancelBehavior: "wait-for-prompt",
        clientCapabilities: {
          fs: { readTextFile: false, writeTextFile: false },
          terminal: false,
          _meta: VIBE_CLIENT_CAPABILITIES_META,
        },
        clientInfo: { name: "t3-code", version: "0.0.0" },
        ...(resumeSessionId === undefined ? {} : { resumeSessionId }),
      }),
    );
    return yield* Effect.service(AcpSessionRuntime.AcpSessionRuntime).pipe(Effect.provide(context));
  }).pipe(Effect.provide(runtimeLayer));
}

function openAuth(mode: string, report: string) {
  return makeVibeSubscriptionAuth({
    instanceId: INSTANCE,
    command: FIXTURE,
    environment: childEnvironment(mode, report),
    onChanged: Effect.void,
    studio: memoryStudioKeyStore(),
    vibeHome: { environment: {}, homeDirectory: NodeOS.tmpdir() },
  }).pipe(Effect.provide(runtimeLayer));
}

function watch(
  auth: { readonly subscribe: (owner: string) => Stream.Stream<ProviderAuthState> },
  phase: ProviderAuthState["phase"],
) {
  return Effect.gen(function* () {
    const ready = yield* Deferred.make<void>();
    const fiber = yield* Effect.gen(function* () {
      yield* Deferred.succeed(ready, undefined);
      return yield* auth.subscribe("owner").pipe(
        Stream.takeUntil(
          (state) =>
            state.phase === phase || state.phase === "failed" || state.phase === "cancelled",
        ),
        Stream.runCollect,
      );
    }).pipe(Effect.forkScoped);
    yield* Deferred.await(ready);
    return fiber;
  });
}

describe("Mistral Vibe runtime", () => {
  it.live("streams, cancels, and reloads a fixture session without an API key", () =>
    Effect.gen(function* () {
      const completedReport = reportFile("completed");
      const cancelledReport = reportFile("cancelled");
      const loadedReport = reportFile("loaded");

      const runtime = yield* openRuntime(completedReport, "turn");
      const started = yield* runtime.start();
      assert.equal(started.sessionId, "fixture-session");
      const deltas = yield* runtime.getEvents().pipe(
        Stream.filter((event) => event._tag === "ContentDelta"),
        Stream.take(1),
        Stream.runCollect,
        Effect.forkScoped,
      );
      const completed = yield* runtime.prompt({
        prompt: [{ type: "text", text: "fixture prompt" }],
      });
      assert.equal(completed.stopReason, "end_turn");
      const streamed = yield* Fiber.join(deltas);
      assert.deepEqual(
        streamed.map((event) => (event._tag === "ContentDelta" ? event.text : "")),
        ["fixture-token"],
      );
      const completedWire = yield* readReport(completedReport);
      assert.equal(completedWire.apiKeyPresent, false);
      assert.equal(completedWire.methods.includes("session/new"), true);
      assert.deepEqual(completedWire.clientMeta, VIBE_CLIENT_CAPABILITIES_META);

      const cancelling = yield* openRuntime(cancelledReport, "turn");
      yield* cancelling.start();
      // Cancel waits until the session event stream acknowledges its barrier.
      yield* cancelling.getEvents().pipe(
        Stream.takeUntil((event) => event._tag === "EventStreamBarrier"),
        Stream.runForEach((event) =>
          event._tag === "EventStreamBarrier"
            ? Deferred.succeed(event.acknowledge, undefined).pipe(Effect.asVoid)
            : Effect.void,
        ),
        Effect.forkScoped,
      );
      const dispatched = yield* Deferred.make<void>();
      const pending = yield* cancelling
        .prompt({ prompt: [{ type: "text", text: "hold" }] }, { dispatched })
        .pipe(Effect.forkScoped);
      yield* Deferred.await(dispatched);
      yield* cancelling.cancel;
      const cancelled = yield* Fiber.join(pending);
      assert.equal(cancelled.stopReason, "cancelled");
      assert.equal((yield* readReport(cancelledReport)).cancelled, true);

      const loaded = yield* openRuntime(loadedReport, "turn", "fixture-session");
      const resumed = yield* loaded.start();
      assert.equal(resumed.sessionId, "fixture-session");
      assert.equal((yield* readReport(loadedReport)).methods.includes("session/load"), true);
    }).pipe(Effect.provide(runtimeLayer)),
  );

  it.live("publishes the Studio URL, then success, expiry, denial, and cancel", () =>
    Effect.gen(function* () {
      const successReport = reportFile("auth-success");
      const success = yield* openAuth("auth-success", successReport);
      assert.deepEqual(success.credentialBinding, {
        owner: "provider",
        key: "mistral:vibe-subscription",
      });
      const successSeen = yield* watch(success, "succeeded");
      yield* success.start("owner");
      const successStates = yield* Fiber.join(successSeen);
      const waiting = successStates.find((state) => state.phase === "waiting");
      assert.equal(waiting?.authorizationUrl, "https://console.mistral.ai/vibe/sign-in");
      assert.equal(waiting?.interaction?.type, "browser");
      assert.equal(
        successStates.find((state) => state.phase === "succeeded")?.message,
        "Sign-in complete.",
      );
      assert.equal((yield* readReport(successReport)).apiKeyPresent, false);

      const expiredReport = reportFile("auth-expired");
      const expired = yield* openAuth("auth-expired", expiredReport);
      const expiredSeen = yield* watch(expired, "failed");
      yield* expired.start("owner");
      const expiredStates = yield* Fiber.join(expiredSeen);
      assert.equal(
        expiredStates.find((state) => state.phase === "failed")?.message,
        VIBE_SIGN_IN_EXPIRED,
      );

      const deniedReport = reportFile("auth-denied");
      const denied = yield* openAuth("auth-denied", deniedReport);
      const deniedSeen = yield* watch(denied, "failed");
      yield* denied.start("owner");
      const deniedStates = yield* Fiber.join(deniedSeen);
      assert.equal(
        deniedStates.find((state) => state.phase === "failed")?.message,
        VIBE_SIGN_IN_CANCELLED,
      );

      const heldReport = reportFile("auth-hold");
      const held = yield* openAuth("auth-hold", heldReport);
      const heldSeen = yield* watch(held, "waiting");
      yield* held.start("owner");
      const heldStates = yield* Fiber.join(heldSeen);
      const flowId = heldStates.find((state) => state.phase === "waiting")?.flowId;
      assert.equal(typeof flowId, "string");
      const cancelled = yield* held.cancel("owner", flowId ?? "");
      assert.equal(cancelled.phase, "cancelled");
      assert.equal(cancelled.message, VIBE_SIGN_IN_CANCELLED);
    }).pipe(Effect.provide(runtimeLayer)),
  );
});
