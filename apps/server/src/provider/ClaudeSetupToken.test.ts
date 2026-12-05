// @effect-diagnostics nodeBuiltinImport:off - fixtures are read synchronously while the test is defined.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { ProviderInstanceId, type ProviderAuthState } from "@t3tools/contracts";
import type { ProviderAuthController } from "@t3tools/provider-core/server/auth";
import { CLAUDE_HOST_LOGIN_METHOD_ID } from "@t3tools/shared/subscriptionAccounts";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Redacted from "effect/Redacted";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import { ServerSettingsService } from "../serverSettings.ts";
import { makeClaudeAuth, type ClaudeSharedSignIn } from "./ClaudeAuth.ts";
import type { ClaudeHostLoginConnection, ClaudeLoginEvent } from "./ClaudeHostLogin.ts";
import {
  CLAUDE_OAUTH_TOKEN_ENV,
  CLAUDE_SETUP_TOKEN_METHOD_ID,
  initialClaudeSetupTokenObservation,
  observeClaudeSetupTokenChunk,
  readClaudeOAuthToken,
  writeClaudeOAuthToken,
  type ClaudeSetupTokenConnection,
  type ClaudeSetupTokenEvent,
} from "./ClaudeSetupToken.ts";

const instanceId = ProviderInstanceId.make("claude-fleet-test");
const layer = Layer.mergeAll(NodeServices.layer, NodeCrypto.layer);
const PAGE = "https://claude.ai/oauth/authorize?code=true&x=1";
const FIXTURE_CODE = "fixture-page-code";
const FIXTURE_TOKEN = `sk-ant-oat01-${"fixtureTokenBody_-".repeat(5)}`;

const login = (patch: Partial<ClaudeLoginEvent>): ClaudeSetupTokenEvent => ({
  login: {
    codePrompt: false,
    success: false,
    interrupted: false,
    expired: false,
    wrongCode: false,
    ...patch,
  },
});

const unusedHostLogin: ClaudeHostLoginConnection = {
  begin: Effect.die("host login is not used here"),
  readStatus: Effect.succeed("none"),
};

const makeHarness = () =>
  Effect.gen(function* () {
    const opened = yield* Deferred.make<(event: ClaudeSetupTokenEvent) => Effect.Effect<void>>();
    const writes: Array<string> = [];
    const saved: Array<string | undefined> = [];
    const connection: ClaudeSetupTokenConnection = {
      begin: Effect.gen(function* () {
        const notices = yield* Queue.unbounded<ClaudeSetupTokenEvent>();
        yield* Deferred.succeed(opened, (event) => Queue.offer(notices, event).pipe(Effect.asVoid));
        return {
          observations: Stream.fromQueue(notices),
          write: (data) =>
            Effect.sync(() => {
              writes.push(data);
            }),
          stop: Queue.shutdown(notices).pipe(Effect.asVoid),
        };
      }),
    };
    const shared: ClaudeSharedSignIn = {
      connect: Effect.succeed(connection),
      save: (token) =>
        Effect.sync(() => {
          saved.push(token === undefined ? undefined : Redacted.value(token));
          return true;
        }),
    };
    return { opened, writes, saved, shared };
  });

const waitFor = (
  controller: ProviderAuthController,
  match: (state: ProviderAuthState) => boolean,
) =>
  controller
    .subscribe("owner")
    .pipe(Stream.filter(match), Stream.runHead, Effect.map(Option.getOrThrow));

const record = (controller: ProviderAuthController) =>
  Effect.gen(function* () {
    const seen: Array<string> = [];
    yield* controller.subscribe("owner").pipe(
      Stream.runForEach((state) =>
        Effect.sync(() => {
          seen.push(JSON.stringify(state));
        }),
      ),
      Effect.forkScoped,
    );
    return seen;
  });

// Live clock: the code and Enter go out 150ms apart.
it.live("creates one long-lived sign-in from a page and a code on the user's device", () =>
  Effect.gen(function* () {
    const harness = yield* makeHarness();
    const controller = yield* makeClaudeAuth({
      instanceId,
      connect: Effect.succeed(unusedHostLogin),
      shared: harness.shared,
    });
    const seen = yield* record(controller);
    const started = yield* controller.start(
      "owner",
      Effect.void,
      CLAUDE_SETUP_TOKEN_METHOD_ID,
      undefined,
      undefined,
      ["browser", "code"],
    );
    const emit = yield* Deferred.await(harness.opened);
    yield* emit(login({ url: PAGE }));
    const page = yield* waitFor(controller, (state) => state.interaction?.type === "browser");
    assert.equal(page.authorizationUrl, PAGE);
    yield* emit(login({ codePrompt: true }));
    const prompted = yield* waitFor(controller, (state) => state.interaction?.type === "code");
    assert.deepStrictEqual(prompted.interaction, {
      type: "code",
      id: started.flowId!,
      url: PAGE,
      label: "Code from the Claude sign-in page",
    });
    yield* controller.respond!("owner", {
      instanceId,
      flowId: started.flowId!,
      interactionId: started.flowId!,
      response: { type: "code", value: FIXTURE_CODE },
    });
    // The code, then Enter on its own: Ink takes a chunk ending in Enter as typed text.
    assert.deepStrictEqual(harness.writes, [FIXTURE_CODE, "\r"]);
    const checking = yield* waitFor(controller, (state) => state.phase === "verifying");
    assert.equal(checking.message, "Checking code…");
    yield* emit({ token: Redacted.make(FIXTURE_TOKEN) });
    const done = yield* waitFor(controller, (state) => state.phase === "succeeded");
    assert.equal(done.message, "Sign-in complete.");
    assert.deepStrictEqual(harness.saved, [FIXTURE_TOKEN]);
    assert.isFalse(seen.some((state) => state.includes(FIXTURE_TOKEN)));
    assert.isFalse(seen.some((state) => state.includes(FIXTURE_CODE)));
  }).pipe(Effect.scoped, Effect.provide(layer)),
);

it.effect("falls back to the per-host sign-in when policy refuses a shared one", () =>
  Effect.gen(function* () {
    const harness = yield* makeHarness();
    const controller = yield* makeClaudeAuth({
      instanceId,
      connect: Effect.succeed(unusedHostLogin),
      shared: harness.shared,
    });
    const methods = (yield* waitFor(controller, (state) => (state.methods?.length ?? 0) > 0))
      .methods!;
    assert.deepStrictEqual(
      methods.map((method) => [method.id, method.credentialScope, method.preferred]),
      [
        [CLAUDE_SETUP_TOKEN_METHOD_ID, "fleet-replicable", true],
        [CLAUDE_HOST_LOGIN_METHOD_ID, "per-host", false],
      ],
    );
    assert.isTrue(methods.every((method) => method.remoteCapable === true));
    assert.equal(controller.credentialScope, "fleet-replicable");
    yield* controller.start("owner");
    const emit = yield* Deferred.await(harness.opened);
    yield* emit({ refused: true });
    const failed = yield* waitFor(controller, (state) => state.phase === "failed");
    assert.equal(
      failed.message,
      "This host's Claude Code policy does not allow a sign-in shared across hosts. Sign in for this host only.",
    );
    assert.deepStrictEqual(harness.saved, []);

    const perHost = yield* makeClaudeAuth({ instanceId, connect: Effect.succeed(unusedHostLogin) });
    const only = (yield* waitFor(perHost, (state) => (state.methods?.length ?? 0) > 0)).methods!;
    assert.deepStrictEqual(
      only.map((method) => [method.id, method.credentialScope, method.preferred]),
      [[CLAUDE_HOST_LOGIN_METHOD_ID, "per-host", true]],
    );
    assert.equal(perHost.credentialScope, "per-host");
    assert.isUndefined(perHost.installStaticCredential);
  }).pipe(Effect.scoped, Effect.provide(layer)),
);

it.effect("one host's long-lived sign-in reaches every host, and each can sign out", () =>
  Effect.gen(function* () {
    const hosts = yield* Effect.forEach(["alpha", "beta", "gamma"], () =>
      Effect.service(ServerSettingsService).pipe(Effect.provide(ServerSettingsService.layerTest())),
    );
    const harness = yield* makeHarness();
    const controllers = yield* Effect.forEach(hosts, (settings) =>
      makeClaudeAuth({
        instanceId,
        connect: Effect.succeed(unusedHostLogin),
        shared: {
          connect: harness.shared.connect,
          save: (token) => writeClaudeOAuthToken(settings, instanceId, token),
        },
      }),
    );
    yield* controllers[0]!.start("owner", Effect.void, CLAUDE_SETUP_TOKEN_METHOD_ID);
    const emit = yield* Deferred.await(harness.opened);
    yield* emit({ token: Redacted.make(FIXTURE_TOKEN) });
    yield* waitFor(controllers[0]!, (state) => state.phase === "succeeded");

    // What the fleet's credential.propagate does: read the coordinator's token, install it on each recipient.
    const shared = yield* readClaudeOAuthToken(hosts[0]!, instanceId);
    assert.isDefined(shared);
    let stopped = 0;
    for (const controller of controllers.slice(1)) {
      const state = yield* controller.installStaticCredential!(
        CLAUDE_SETUP_TOKEN_METHOD_ID,
        shared!,
        Effect.sync(() => {
          stopped += 1;
        }),
      );
      assert.equal(state.phase, "succeeded");
    }
    assert.equal(stopped, 2);
    for (const settings of hosts) {
      const variable = (yield* settings.getSettings).providerInstances[
        instanceId
      ]?.environment?.find((candidate) => candidate.name === CLAUDE_OAUTH_TOKEN_ENV);
      assert.deepStrictEqual(variable, {
        name: CLAUDE_OAUTH_TOKEN_ENV,
        value: FIXTURE_TOKEN,
        sensitive: true,
      });
    }

    const signedOut = yield* controllers[1]!.logout(Effect.void);
    assert.equal(signedOut.phase, "idle");
    assert.isUndefined(yield* readClaudeOAuthToken(hosts[1]!, instanceId));
    assert.isDefined(yield* readClaudeOAuthToken(hosts[2]!, instanceId));
    const refused = yield* controllers[2]!.installStaticCredential!(
      "chatgpt-device-code",
      shared!,
      Effect.void,
    ).pipe(Effect.flip);
    assert.equal(refused.detail, "This host does not advertise that sign-in method.");
  }).pipe(Effect.scoped, Effect.provide(layer)),
);

it.effect("signs the host's own Claude login out when no shared sign-in is saved", () =>
  Effect.gen(function* () {
    let hostLogouts = 0;
    const controller = yield* makeClaudeAuth({
      instanceId,
      connect: Effect.succeed(unusedHostLogin),
      shared: { connect: Effect.die("unused"), save: () => Effect.succeed(false) },
      hostLogout: Effect.sync(() => {
        hostLogouts += 1;
      }),
    });
    const state = yield* controller.logout(Effect.void);
    assert.equal(state.message, "Signed out.");
    assert.equal(hostLogouts, 1);
  }).pipe(Effect.scoped, Effect.provide(layer)),
);

it.effect("reads the token from split output and never exposes it in the event", () =>
  Effect.sync(() => {
    const chunks = [
      "\u001b[2K Long-lived authentication token created\n Your OAuth token (valid for 1 year):\n\n",
      `\u001b[1m${FIXTURE_TOKEN.slice(0, 30)}`,
      `${FIXTURE_TOKEN.slice(30)}\u001b[22m\n\n Store this token securely.`,
    ];
    let observation = initialClaudeSetupTokenObservation;
    const events: Array<ClaudeSetupTokenEvent> = [];
    for (const chunk of chunks) {
      observation = observeClaudeSetupTokenChunk(observation, chunk);
      if (observation.event) events.push(observation.event);
    }
    const token = events.find((event) => event.token)?.token;
    assert.equal(token && Redacted.value(token), FIXTURE_TOKEN);
    assert.equal(observation.tail, "");
    assert.isFalse(JSON.stringify(events).includes(FIXTURE_TOKEN));

    const refused = observeClaudeSetupTokenChunk(
      initialClaudeSetupTokenObservation,
      "setup-token creates a long-lived Claude.ai subscription token, which this machine's allowedProviders policy does not permit.\n",
    );
    assert.isTrue(refused.event?.refused);
    assert.isUndefined(refused.event?.token);
  }),
);

it("reads the real setup-token output in any chunking: the whole page link, then the code prompt", () => {
  // Claude Code 2.1.332's bytes under a pty: an OSC 8 hyperlink, and words laid out with cursor moves.
  const raw = NodeFS.readFileSync(
    NodePath.join(
      import.meta.dirname,
      "../../../../packages/shared/src/fixtures/claude-setup-token-2.1.332.bin",
    ),
    "utf8",
  );
  for (const size of [1, 7, 64, 4096]) {
    let observation = initialClaudeSetupTokenObservation;
    const urls: string[] = [];
    let prompted = false;
    for (let index = 0; index < raw.length; index += size) {
      observation = observeClaudeSetupTokenChunk(observation, raw.slice(index, index + size));
      if (observation.event?.login?.url) urls.push(observation.event.login.url);
      prompted ||= observation.event?.login?.codePrompt === true;
    }
    assert.deepStrictEqual(urls, [
      "https://claude.ai/oauth/authorize?IQzgfthjgx67-9OU8bpsIwLtd1kFUquFiiejg2fp-NZg",
    ]);
    // The phone then shows a field for the code from the Claude page.
    assert.isTrue(prompted, `code prompt seen with ${size}-byte chunks`);
  }
});

// Claude Code 2.1.332 on apex prints this short page link itself, as link and text; the full
// OAuth query (with a localhost redirect) goes only to the host's own browser.
it("hands the phone exactly the page link Claude prints on apex", () => {
  const raw = NodeFS.readFileSync(
    NodePath.join(
      import.meta.dirname,
      "../../../../packages/shared/src/fixtures/claude-setup-token-apex-100col-2.1.332.bin",
    ),
    "utf8",
  );
  const printed = /\x1b\]8;[^;]*;([^\x07]+)\x07\x1b\[38;5;246m([^\x1b]+)\x1b/.exec(raw)!;
  assert.equal(printed[1], printed[2], "the link target is the text Claude shows");
  for (const size of [1, 13, 100, 4096]) {
    let observation = initialClaudeSetupTokenObservation;
    const urls: string[] = [];
    for (let index = 0; index < raw.length; index += size) {
      observation = observeClaudeSetupTokenChunk(observation, raw.slice(index, index + size));
      if (observation.event?.login?.url) urls.push(observation.event.login.url);
    }
    assert.deepStrictEqual(urls, [printed[1]]);
  }
});

// Live clock: the code and Enter go out 150ms apart.
it.live("a refused code asks again on the phone, from the real CLI's bytes", () =>
  Effect.gen(function* () {
    // Claude Code 2.1.332 under a pty: the page and prompt; after a bogus code and Enter,
    // "OAuth error: That code wasn't accepted … Press Enter to retry"; after Enter,
    // "Retrying sign-in…", a new page and the prompt again.
    const raw = NodeFS.readFileSync(
      NodePath.join(
        import.meta.dirname,
        "../../../../packages/shared/src/fixtures/claude-setup-token-wrong-code-retry-2.1.332.bin",
      ),
      "utf8",
    );
    const answerAt = raw.indexOf("*****");
    const retryAt = raw.indexOf("Retrying");
    const firstPage = /\x1b\]8;[^;]*;(https:\/\/claude\.ai\/oauth\/authorize\?[^\x07\x1b]+)/.exec(
      raw,
    )![1];
    const writes: Array<string> = [];
    const enters = yield* Queue.unbounded<number>();
    const connection: ClaudeSetupTokenConnection = {
      begin: Effect.gen(function* () {
        const notices = yield* Queue.unbounded<ClaudeSetupTokenEvent>();
        let observation = initialClaudeSetupTokenObservation;
        const replay = (bytes: string) =>
          Effect.forEach(
            Array.from({ length: Math.ceil(bytes.length / 64) }, (_, index) =>
              bytes.slice(index * 64, index * 64 + 64),
            ),
            (chunk) =>
              Effect.suspend(() => {
                observation = observeClaudeSetupTokenChunk(observation, chunk);
                return observation.event ? Queue.offer(notices, observation.event) : Effect.void;
              }),
            { discard: true },
          );
        yield* replay(raw.slice(0, answerAt));
        // Claude answers each Enter: the refusal after the first, the new page after the second.
        yield* Queue.take(enters).pipe(
          Effect.andThen(replay(raw.slice(answerAt, retryAt))),
          Effect.andThen(Queue.take(enters)),
          Effect.andThen(replay(raw.slice(retryAt))),
          Effect.forkScoped,
        );
        return {
          observations: Stream.fromQueue(notices),
          write: (data) =>
            Effect.sync(() => writes.push(data)).pipe(
              Effect.andThen(data === "\r" ? Queue.offer(enters, writes.length) : Effect.void),
              Effect.asVoid,
            ),
          stop: Queue.shutdown(notices).pipe(Effect.asVoid),
        };
      }),
    };
    const controller = yield* makeClaudeAuth({
      instanceId,
      connect: Effect.succeed(unusedHostLogin),
      shared: { connect: Effect.succeed(connection), save: () => Effect.succeed(true) },
    });
    const started = yield* controller.start(
      "owner",
      Effect.void,
      CLAUDE_SETUP_TOKEN_METHOD_ID,
      undefined,
      undefined,
      ["browser", "code"],
    );
    const prompted = yield* waitFor(controller, (state) => state.interaction?.type === "code");
    assert.equal(prompted.message, null);
    yield* controller.respond!("owner", {
      instanceId,
      flowId: started.flowId!,
      interactionId: started.flowId!,
      response: { type: "code", value: "bogusCode0123456789#state-abcdef" },
    });
    const again = yield* waitFor(
      controller,
      (state) => state.interaction?.type === "code" && state.message !== null,
    );
    // The code, Enter on its own, then Enter for Claude's retry.
    assert.deepStrictEqual(writes, ["bogusCode0123456789#state-abcdef", "\r", "\r"]);
    assert.equal(
      again.message,
      "That code didn't work. Paste it again or open the sign-in page for a new one.",
    );
    assert.equal(again.phase, "waiting");
    // Claude prints the same page again after the retry; it gives a new code.
    assert.equal(again.authorizationUrl, firstPage);
  }).pipe(Effect.scoped, Effect.provide(layer)),
);

it.effect("says so when Claude stays silent for 30 seconds after the code", () =>
  Effect.gen(function* () {
    const harness = yield* makeHarness();
    const controller = yield* makeClaudeAuth({
      instanceId,
      connect: Effect.succeed(unusedHostLogin),
      shared: harness.shared,
    });
    const started = yield* controller.start(
      "owner",
      Effect.void,
      CLAUDE_SETUP_TOKEN_METHOD_ID,
      undefined,
      undefined,
      ["browser", "code"],
    );
    const emit = yield* Deferred.await(harness.opened);
    yield* emit(login({ url: PAGE }));
    yield* emit(login({ codePrompt: true }));
    yield* waitFor(controller, (state) => state.interaction?.type === "code");
    const answered = yield* controller.respond!("owner", {
      instanceId,
      flowId: started.flowId!,
      interactionId: started.flowId!,
      response: { type: "code", value: FIXTURE_CODE },
    }).pipe(Effect.forkScoped);
    const settle = Effect.forEach(Array.from({ length: 20 }), () => Effect.yieldNow, {
      discard: true,
    });
    yield* settle;
    yield* TestClock.adjust("150 millis");
    yield* Fiber.join(answered);
    yield* waitFor(controller, (state) => state.phase === "verifying");
    yield* settle;
    yield* TestClock.adjust("31 seconds");
    const failed = yield* waitFor(controller, (state) => state.phase === "failed");
    assert.equal(failed.message, "Claude did not answer the code. Try again.");
  }).pipe(Effect.scoped, Effect.provide(layer)),
);
