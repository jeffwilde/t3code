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
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";

import { makeClaudeAuth } from "./ClaudeAuth.ts";
import {
  classifyClaudeAuthStatus,
  observeClaudeLoginChunk,
  offerClaudeHostLogin,
  type ClaudeAuthKind,
  type ClaudeHostLoginConnection,
  type ClaudeHostLoginSession,
  type ClaudeLoginEvent,
} from "./ClaudeHostLogin.ts";

const instanceId = ProviderInstanceId.make("claude-host-test");
const layer = Layer.mergeAll(NodeServices.layer, NodeCrypto.layer);
const PAGE = "https://platform.claude.com/oauth/authorize?x=1";
const FIXTURE_CODE = "fixture-wrong-code";

interface LiveSession extends ClaudeHostLoginSession {
  readonly emit: (event: ClaudeLoginEvent) => Effect.Effect<void>;
}

interface Calls {
  begins: number;
  stops: number;
  writes: string[];
  status: ClaudeAuthKind;
}

const event = (patch: Partial<ClaudeLoginEvent>): ClaudeLoginEvent => ({
  codePrompt: false,
  success: false,
  interrupted: false,
  expired: false,
  wrongCode: false,
  ...patch,
});

const makeHarness = () =>
  Effect.gen(function* () {
    const calls: Calls = { begins: 0, stops: 0, writes: [], status: "none" };
    const opened = yield* Deferred.make<LiveSession>();
    const connection: ClaudeHostLoginConnection = {
      begin: Effect.gen(function* () {
        calls.begins += 1;
        const notices = yield* Queue.unbounded<ClaudeLoginEvent>();
        const session: LiveSession = {
          observations: Stream.fromQueue(notices),
          write: (data) =>
            Effect.sync(() => {
              calls.writes.push(data);
            }),
          stop: Queue.shutdown(notices).pipe(
            Effect.andThen(
              Effect.sync(() => {
                calls.stops += 1;
              }),
            ),
          ),
          emit: (value) => Queue.offer(notices, value).pipe(Effect.asVoid),
        };
        yield* Deferred.succeed(opened, session);
        return session;
      }),
      readStatus: Effect.sync(() => calls.status),
    };
    return { calls, connection, opened };
  });

const waitFor = (controller: ProviderAuthController, phase: ProviderAuthState["phase"]) =>
  controller.subscribe("owner").pipe(
    Stream.filter((state) => state.phase === phase),
    Stream.runHead,
    Effect.map(Option.getOrThrow),
  );

const start = (connection: ClaudeHostLoginConnection, patch?: { readonly timeoutMs?: number }) =>
  makeClaudeAuth({
    instanceId,
    connect: Effect.succeed(connection),
    statusPollMs: 20,
    ...(patch?.timeoutMs === undefined ? {} : { timeoutMs: patch.timeoutMs }),
  });

it.live("continues when the host reports a Claude subscription without a code", () =>
  Effect.gen(function* () {
    const harness = yield* makeHarness();
    const seen: string[] = [];
    const controller = yield* start(harness.connection);
    yield* controller.subscribe("owner").pipe(
      Stream.runForEach((state) =>
        Effect.sync(() => {
          seen.push(JSON.stringify(state));
        }),
      ),
      Effect.forkScoped,
    );
    yield* controller.start("owner");
    const session = yield* Deferred.await(harness.opened);
    yield* session.emit(event({ url: PAGE }));
    const waiting = yield* waitFor(controller, "waiting");
    assert.equal(waiting.interaction?.type, "browser");
    if (waiting.interaction?.type === "browser") {
      assert.equal(waiting.interaction.url, PAGE);
      assert.equal(waiting.interaction.acceptsCallback, false);
      assert.equal(waiting.interaction.requiresConsent, false);
    }
    harness.calls.status = "subscription";
    const done = yield* waitFor(controller, "succeeded");
    assert.equal(done.message, "Sign-in complete.");
    assert.equal(harness.calls.begins, 1);
    assert.equal(harness.calls.writes.length, 0);
    assert.equal(
      seen.some((entry) => entry.includes(FIXTURE_CODE)),
      false,
    );
  }).pipe(Effect.scoped, Effect.provide(layer)),
);

it.live("returns a one-time code to the same host attempt", () =>
  Effect.gen(function* () {
    const harness = yield* makeHarness();
    const seen: string[] = [];
    const controller = yield* start(harness.connection);
    yield* controller.subscribe("owner").pipe(
      Stream.runForEach((state) =>
        Effect.sync(() => {
          seen.push(JSON.stringify(state));
        }),
      ),
      Effect.forkScoped,
    );
    const started = yield* controller.start("owner");
    const session = yield* Deferred.await(harness.opened);
    yield* session.emit(event({ url: PAGE }));
    yield* waitFor(controller, "waiting");
    yield* session.emit(event({ codePrompt: true }));
    const prompted = yield* controller.subscribe("owner").pipe(
      Stream.filter((state) => state.interaction?.type === "terminal"),
      Stream.runHead,
      Effect.map(Option.getOrThrow),
    );
    assert.equal(prompted.interaction?.type, "terminal");
    if (prompted.interaction?.type === "terminal") {
      assert.equal(prompted.interaction.output, `${PAGE}\nPaste code here if prompted`);
    }
    yield* controller.respond!("owner", {
      instanceId,
      flowId: started.flowId!,
      interactionId: prompted.interaction!.id,
      response: { type: "terminal", data: `${FIXTURE_CODE}\n` },
    });
    yield* session.emit(event({ wrongCode: true }));
    const again = yield* controller.subscribe("owner").pipe(
      Stream.filter(
        (state) =>
          state.interaction?.type === "terminal" &&
          state.interaction.output === `${PAGE}\nPaste code here if prompted`,
      ),
      Stream.runHead,
      Effect.map(Option.getOrThrow),
    );
    yield* controller.respond!("owner", {
      instanceId,
      flowId: started.flowId!,
      interactionId: again.interaction!.id,
      response: { type: "terminal", data: "fixture-next-code\n" },
    });
    assert.equal(harness.calls.begins, 1);
    assert.equal(harness.calls.writes.length, 2);
    harness.calls.status = "subscription";
    const done = yield* waitFor(controller, "succeeded");
    assert.equal(done.phase, "succeeded");
    assert.equal(
      seen.some((entry) => entry.includes(FIXTURE_CODE)),
      false,
    );
    assert.equal(
      seen.some((entry) => entry.includes("fixture-next-code")),
      false,
    );
  }).pipe(Effect.scoped, Effect.provide(layer)),
);

it.live("stops the host attempt when sign-in is cancelled", () =>
  Effect.gen(function* () {
    const harness = yield* makeHarness();
    const controller = yield* start(harness.connection);
    const started = yield* controller.start("owner");
    const session = yield* Deferred.await(harness.opened);
    yield* session.emit(event({ url: PAGE }));
    yield* waitFor(controller, "waiting");
    const cancelled = yield* controller.cancel("owner", started.flowId!);
    assert.equal(cancelled.phase, "cancelled");
    assert.equal(cancelled.message, "Sign-in cancelled.");
    assert.equal(harness.calls.stops >= 1, true);
    assert.equal(harness.calls.status, "none");
  }).pipe(Effect.scoped, Effect.provide(layer)),
);

it.live("treats the CLI interrupt text as a cancelled sign-in", () =>
  Effect.gen(function* () {
    const harness = yield* makeHarness();
    const controller = yield* start(harness.connection);
    yield* controller.start("owner");
    const session = yield* Deferred.await(harness.opened);
    yield* session.emit(event({ interrupted: true }));
    const failed = yield* waitFor(controller, "failed");
    assert.equal(failed.message, "Sign-in cancelled.");
    assert.equal(harness.calls.stops >= 1, true);
    assert.equal(harness.calls.status, "none");
  }).pipe(Effect.scoped, Effect.provide(layer)),
);

it.live("expires a host login from the provider phrase or the attempt timer", () =>
  Effect.gen(function* () {
    const phrase = yield* makeHarness();
    const phraseController = yield* start(phrase.connection);
    yield* phraseController.start("owner");
    const phraseSession = yield* Deferred.await(phrase.opened);
    yield* phraseSession.emit(event({ expired: true }));
    const expired = yield* waitFor(phraseController, "failed");
    assert.equal(expired.message, "Sign-in expired. Start again.");

    const timed = yield* makeHarness();
    const timedController = yield* start(timed.connection, { timeoutMs: 1000 });
    yield* timedController.start("owner");
    const timedSession = yield* Deferred.await(timed.opened);
    yield* timedSession.emit(event({ url: PAGE }));
    yield* waitFor(timedController, "waiting");
    const failed = yield* waitFor(timedController, "failed");
    assert.equal(failed.message, "Sign-in expired. Start again.");
    assert.equal(timed.calls.stops >= 1, true);
  }).pipe(Effect.scoped, Effect.provide(layer)),
);

it.live("does not accept a success line or an API key without a subscription status", () =>
  Effect.gen(function* () {
    const missing = yield* makeHarness();
    const missingController = yield* start(missing.connection);
    yield* missingController.start("owner");
    const missingSession = yield* Deferred.await(missing.opened);
    yield* missingSession.emit(event({ url: PAGE, success: true }));
    const missingFailed = yield* waitFor(missingController, "failed");
    assert.equal(
      missingFailed.message,
      "The selected host did not report a Claude subscription after sign-in.",
    );

    const apiKey = yield* makeHarness();
    apiKey.calls.status = "api-key";
    const apiKeyController = yield* start(apiKey.connection);
    yield* apiKeyController.start("owner");
    const apiKeySession = yield* Deferred.await(apiKey.opened);
    yield* apiKeySession.emit(event({ success: true }));
    const apiKeyFailed = yield* waitFor(apiKeyController, "failed");
    assert.equal(
      apiKeyFailed.message,
      "The selected host did not report a Claude subscription after sign-in.",
    );
  }).pipe(Effect.scoped, Effect.provide(layer)),
);

it.live("keeps the one-time code out of the parsed login event", () =>
  Effect.sync(() => {
    const observed = observeClaudeLoginChunk({
      pending: "",
      chunk: `Open ${PAGE}\nPaste code here if prompted ${FIXTURE_CODE}`,
      urlFound: false,
      prompted: false,
    });
    assert.equal(observed.event?.url, PAGE);
    assert.equal(observed.event?.codePrompt, true);
    assert.equal(JSON.stringify(observed.event ?? {}).includes(FIXTURE_CODE), false);
    const http = observeClaudeLoginChunk({
      pending: "",
      chunk: "http://platform.claude.com/oauth/authorize",
      urlFound: false,
      prompted: false,
    });
    assert.isUndefined(http.event?.url);
    const foreign = observeClaudeLoginChunk({
      pending: "",
      chunk: "https://evil.com/oauth/authorize",
      urlFound: false,
      prompted: false,
    });
    assert.isUndefined(foreign.event?.url);
  }),
);

it.live("classifies Claude status without treating an API key as a subscription", () =>
  Effect.sync(() => {
    assert.equal(
      classifyClaudeAuthStatus({ loggedIn: true, authMethod: "claude.ai" }),
      "subscription",
    );
    assert.equal(
      classifyClaudeAuthStatus({ loggedIn: false, authMethod: "none", apiProvider: "firstParty" }),
      "none",
    );
    assert.equal(
      classifyClaudeAuthStatus({ loggedIn: true, authMethod: "apiKey", apiProvider: "firstParty" }),
      "api-key",
    );
    assert.equal(classifyClaudeAuthStatus({ loggedIn: true, apiProvider: "bedrock" }), "api-key");
    assert.equal(classifyClaudeAuthStatus("not-json"), "none");
  }),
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

it.live("offers host login only for an installed Claude without an API credential", () =>
  Effect.sync(() => {
    const offered = offerClaudeHostLogin(providerDraft({}));
    assert.equal(offered.setup?.canAuthenticate, true);
    assert.equal(offered.auth.canLogout, false);
    for (const type of ["apiKey", "bedrock", "customEndpoint", "env_var"] as const) {
      const skipped = offerClaudeHostLogin(providerDraft({ type }));
      assert.equal(skipped.setup?.canAuthenticate, false);
      assert.equal(skipped.auth.canLogout, undefined);
    }
    const missing = offerClaudeHostLogin(providerDraft({ installed: false }));
    assert.equal(missing.setup?.canAuthenticate, false);
  }),
);
