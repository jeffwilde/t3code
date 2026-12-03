import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { EnvironmentId, ProviderInstanceId, ProviderSetupError } from "@t3tools/contracts";
import * as CodexClient from "effect-codex-app-server/client";
import type * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Redacted from "effect/Redacted";
import * as Sink from "effect/Sink";
import * as Stdio from "effect/Stdio";
import * as Stream from "effect/Stream";

import {
  CODEX_BROKERED_METHOD_ID,
  CodexChatGptBrokerClient,
  CodexChatGptCustodian,
  codexAccessTokenClaims,
  encodeCodexBrokerBinding,
  issueCodexBrokeredTokens,
  issuedKey,
  layerBrokerClientInProcess,
  layerCustodian,
  loginWithBrokeredTokens,
  makeCodexBrokerBindingStore,
} from "./CodexChatGptBroker.ts";
import { makeCodexDeviceCodeAuth, type CodexDeviceCodeConnection } from "./CodexDeviceCodeAuth.ts";

const instanceId = ProviderInstanceId.make("codex");
const custodianHost = EnvironmentId.make("env-custodian");
const memberHost = EnvironmentId.make("env-member");
const ACCOUNT = "acct-fleet-1";
const REFRESH_TOKEN = "rt-only-on-the-custodian";

const accessToken = (serial: number, expiresAtSeconds: number, plan = "pro") =>
  [
    Buffer.from(JSON.stringify({ alg: "none" })).toString("base64url"),
    Buffer.from(
      JSON.stringify({
        exp: expiresAtSeconds,
        serial,
        "https://api.openai.com/auth": { chatgpt_account_id: ACCOUNT, chatgpt_plan_type: plan },
      }),
    ).toString("base64url"),
    "signature",
  ].join(".");

type Frame = Record<string, unknown> & { readonly id?: string | number; readonly method?: string };

/** The test plays the Codex app-server on the far side of a real client. */
const makePeer = Effect.gen(function* () {
  const input = yield* Queue.unbounded<Uint8Array, Cause.Done<void>>();
  const output = yield* Queue.unbounded<string>();
  const decoder = new TextDecoder();
  const client = yield* CodexClient.make(
    Stdio.make({
      args: Effect.succeed([]),
      stdin: Stream.fromQueue(input),
      stdout: () =>
        Sink.forEach((chunk: string | Uint8Array) =>
          Queue.offer(
            output,
            typeof chunk === "string" ? chunk : decoder.decode(chunk, { stream: true }),
          ),
        ),
      stderr: () => Sink.drain,
    }),
  );
  let buffer = "";
  const received: Array<Frame> = [];
  const next = Effect.gen(function* () {
    while (!buffer.includes("\n")) buffer += yield* Queue.take(output);
    const end = buffer.indexOf("\n");
    const frame = JSON.parse(buffer.slice(0, end)) as Frame;
    buffer = buffer.slice(end + 1);
    received.push(frame);
    return frame;
  });
  const send = (frame: Frame) =>
    Queue.offer(input, new TextEncoder().encode(`${JSON.stringify(frame)}\n`)).pipe(Effect.asVoid);
  return { client, next, send, received };
});

it.effect("reads the account and expiry from a ChatGPT access token", () =>
  Effect.sync(() => {
    assert.deepStrictEqual(codexAccessTokenClaims(accessToken(1, 2_000_000_000, "plus")), {
      expiresAtMs: 2_000_000_000_000,
      chatgptAccountId: ACCOUNT,
      chatgptPlanType: "plus",
    });
    assert.isUndefined(codexAccessTokenClaims("sk-not-a-jwt"));
  }),
);

it.effect(
  "a member's app-server runs on the custodian's tokens and never sees a refresh token",
  () =>
    Effect.gen(function* () {
      const custodianPeer = yield* makePeer;
      const memberPeer = yield* makePeer;
      const authRequests: Array<unknown> = [];
      let serial = 0;
      // The custodian's own Codex login: it alone holds REFRESH_TOKEN and hands out access tokens.
      yield* Effect.gen(function* () {
        while (true) {
          const frame = yield* custodianPeer.next;
          if (frame.method !== "getAuthStatus") continue;
          authRequests.push(frame.params);
          const refresh = (frame.params as { refreshToken?: boolean }).refreshToken === true;
          if (refresh) serial += 1;
          yield* custodianPeer.send({
            id: frame.id!,
            result: {
              authMethod: "chatgpt",
              authToken: accessToken(serial, 4_000_000_000),
              requiresOpenaiAuth: true,
            },
          });
        }
      }).pipe(Effect.forkScoped);

      const fleet = layerBrokerClientInProcess(memberHost).pipe(Layer.provideMerge(layerCustodian));
      yield* Effect.gen(function* () {
        const custodian = yield* CodexChatGptCustodian;
        const broker = yield* CodexChatGptBrokerClient;
        yield* custodian.register(instanceId, (reason) =>
          issueCodexBrokeredTokens(instanceId, custodianPeer.client, reason),
        );
        const login = yield* loginWithBrokeredTokens(memberPeer.client, (reason) =>
          broker.fetch({ custodian: custodianHost, credentialId: "cred-1", instanceId, reason }),
        ).pipe(Effect.forkScoped);
        const start = yield* memberPeer.next;
        assert.equal(start.method, "account/login/start");
        assert.deepStrictEqual(start.params, {
          type: "chatgptAuthTokens",
          accessToken: accessToken(0, 4_000_000_000),
          chatgptAccountId: ACCOUNT,
          chatgptPlanType: "pro",
        });
        yield* memberPeer.send({ id: start.id!, result: { type: "chatgptAuthTokens" } });
        assert.isTrue(yield* Fiber.join(login));

        // Codex got a 401 and asks its host app for a fresh token.
        yield* memberPeer.send({
          id: "server-1",
          method: "account/chatgptAuthTokens/refresh",
          params: { reason: "unauthorized", previousAccountId: ACCOUNT },
        });
        const refreshed = yield* memberPeer.next;
        assert.deepStrictEqual(refreshed, {
          id: "server-1",
          result: {
            accessToken: accessToken(1, 4_000_000_000),
            chatgptAccountId: ACCOUNT,
            chatgptPlanType: "pro",
          },
        });
        assert.deepStrictEqual(authRequests, [
          { includeToken: true, refreshToken: false },
          { includeToken: true, refreshToken: true },
        ]);
        assert.equal((yield* custodian.issued).get(issuedKey(memberHost, instanceId)), 2);
        assert.isFalse(JSON.stringify(memberPeer.received).includes(REFRESH_TOKEN));
        assert.isFalse(JSON.stringify(memberPeer.received).toLowerCase().includes("refreshtoken"));

        yield* custodian.revoke(memberHost);
        const refused = yield* broker
          .fetch({
            custodian: custodianHost,
            credentialId: "cred-1",
            instanceId,
            reason: "initial",
          })
          .pipe(Effect.flip);
        assert.equal(refused.detail, "This host has no ChatGPT sign-in for Codex to share.");
      }).pipe(Effect.provide(fleet));
    }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
);

it.effect("the custodian refreshes a nearly expired token and refuses an API-key login", () =>
  Effect.gen(function* () {
    const peer = yield* makePeer;
    const answers = [
      { authMethod: "chatgpt", authToken: accessToken(0, 1), requiresOpenaiAuth: true },
      { authMethod: "chatgpt", authToken: accessToken(1, 4_000_000_000), requiresOpenaiAuth: true },
      { authMethod: "apikey", authToken: "sk-proj-fixture", requiresOpenaiAuth: true },
    ];
    const seen: Array<unknown> = [];
    yield* Effect.gen(function* () {
      for (const answer of answers) {
        const frame = yield* peer.next;
        seen.push(frame.params);
        yield* peer.send({ id: frame.id!, result: answer });
      }
    }).pipe(Effect.forkScoped);
    const fresh = yield* issueCodexBrokeredTokens(instanceId, peer.client, "initial");
    assert.equal(fresh.accessToken, accessToken(1, 4_000_000_000));
    assert.deepStrictEqual(seen, [
      { includeToken: true, refreshToken: false },
      { includeToken: true, refreshToken: true },
    ]);
    const apiKey = yield* issueCodexBrokeredTokens(instanceId, peer.client, "initial").pipe(
      Effect.flip,
    );
    assert.equal(apiKey.detail, "This host has no ChatGPT sign-in for Codex to share.");
  }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
);

it.effect("without a custodian the host keeps its own login, and its sign-in still works", () =>
  Effect.gen(function* () {
    const peer = yield* makePeer;
    const kept = yield* loginWithBrokeredTokens(peer.client, () =>
      Effect.fail(
        new ProviderSetupError({ instanceId, operation: "broker", detail: "unreachable" }),
      ),
    );
    assert.isFalse(kept);
    assert.deepStrictEqual(peer.received, []);

    let stored: Option.Option<Uint8Array> = Option.none();
    const store = makeCodexBrokerBindingStore({
      get: Effect.sync(() => stored),
      set: (bytes) =>
        Effect.sync(() => {
          stored = Option.some(bytes);
        }),
      remove: Effect.sync(() => {
        stored = Option.none();
      }),
    });
    let logouts = 0;
    const connection: CodexDeviceCodeConnection = {
      begin: Effect.die("not started here"),
      readAccount: Effect.succeed(null),
      logout: Effect.sync(() => {
        logouts += 1;
      }),
    };
    const auth = yield* makeCodexDeviceCodeAuth({
      instanceId,
      connect: Effect.succeed(connection),
      broker: store,
    });
    assert.equal(auth.credentialScope, "fleet-brokered");
    const binding = { custodian: custodianHost, credentialId: "cred-1" };
    yield* auth.installStaticCredential!(
      CODEX_BROKERED_METHOD_ID,
      Redacted.make(encodeCodexBrokerBinding(binding)),
      Effect.void,
    );
    assert.deepStrictEqual(Option.getOrUndefined(yield* store.read), binding);
    const wrong = yield* auth.installStaticCredential!(
      "openai-api-key",
      Redacted.make("{}"),
      Effect.void,
    ).pipe(Effect.flip);
    assert.equal(wrong.detail, "This host does not accept that shared sign-in.");
    // Signing out leaves the shared sign-in first, then this host's own login.
    yield* auth.logout(Effect.void);
    assert.isTrue(Option.isNone(yield* store.read));
    assert.equal(logouts, 0);
    yield* auth.logout(Effect.void);
    assert.equal(logouts, 1);
  }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
);
