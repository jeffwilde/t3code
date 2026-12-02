import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";

import { MistralSettings } from "../settings.ts";
import { API_SPEND_STATUS, VIBE_SPEND_STATUS } from "../testing.ts";
import { checkMistralProviderStatus } from "./status.ts";

const decodeSettings = Schema.decodeUnknownSync(MistralSettings);

const BUDGET = {
  vibe_budget: {
    usage_percentage: 0,
    initial_budget: 300,
    currency: "USD",
    reset_at: "2027-01-01T00:00:00Z",
    payg_enabled: false,
  },
  api_budget: {
    usage_percentage: 0,
    initial_budget: 30,
    currency: "USD",
    reset_at: "2027-01-01T00:00:00Z",
    payg_enabled: false,
  },
  usage_percentage: 0,
  initial_budget: 30,
  currency: "USD",
  reset_at: "2027-01-01T00:00:00Z",
};

const SUBSCRIPTION = {
  plan_name: "INDIVIDUAL",
  payg_enabled: false,
  vibe_payg_enabled: false,
  enterprise: false,
};

const MODELS = {
  data: [
    {
      id: "codestral-2508",
      name: "codestral-2508",
      capabilities: { completion_chat: true },
      deprecation: null,
    },
  ],
};

function accountClient() {
  return HttpClient.make((request) => {
    const body = request.url.endsWith("/billing/budget")
      ? BUDGET
      : request.url.endsWith("/billing/subscription")
        ? SUBSCRIPTION
        : MODELS;
    return Effect.succeed(HttpClientResponse.fromWeb(request, Response.json(body)));
  });
}

function versionSpawner(launches: string[]) {
  return ChildProcessSpawner.make((command) => {
    if (ChildProcess.isStandardCommand(command)) launches.push(command.command);
    return Effect.succeed(
      ChildProcessSpawner.makeHandle({
        pid: ChildProcessSpawner.ProcessId(1),
        exitCode: Effect.succeed(ChildProcessSpawner.ExitCode(0)),
        isRunning: Effect.succeed(false),
        kill: () => Effect.void,
        unref: Effect.succeed(Effect.void),
        stdin: Sink.drain,
        stdout: Stream.encodeText(Stream.make("vibe-acp 3.1.5\n")),
        stderr: Stream.empty,
        all: Stream.empty,
        getInputFd: () => Sink.drain,
        getOutputFd: () => Stream.empty,
      }),
    );
  });
}

describe("Mistral provider status", () => {
  it.effect("names the API pool and does not spawn vibe-acp", () =>
    Effect.gen(function* () {
      const snapshot = yield* checkMistralProviderStatus(
        decodeSettings({ enabled: true, allowance: "api" }),
        { MISTRAL_API_KEY: "test-key" },
      ).pipe(
        Effect.provideService(HttpClient.HttpClient, accountClient()),
        Effect.provideService(
          ChildProcessSpawner.ChildProcessSpawner,
          ChildProcessSpawner.make(() => Effect.die("API allowance must not spawn a process")),
        ),
        Effect.provide(NodeCrypto.layer),
      );
      assert.equal(snapshot.status, "ready");
      assert.equal(snapshot.installed, true);
      assert.equal(snapshot.message?.includes(API_SPEND_STATUS), true);
      assert.equal(snapshot.message?.includes("INDIVIDUAL"), true);
      assert.deepEqual(snapshot.usageLimits?.windows.map((window) => window.id).toSorted(), [
        "api",
        "vibe",
      ]);
      const api = snapshot.usageLimits?.windows.find((window) => window.id === "api");
      assert.equal(api?.spendPool, "api");
      assert.equal(api?.remainingAmount, 30);
      assert.deepEqual(api?.modelIds, ["mistral/codestral-2508"]);
      assert.deepEqual(
        snapshot.models.map((model) => model.slug),
        ["codestral-2508"],
      );
    }),
  );

  it.effect("names the Vibe pool after probing vibe-acp", () =>
    Effect.gen(function* () {
      const launches: string[] = [];
      const snapshot = yield* checkMistralProviderStatus(
        decodeSettings({ enabled: true, allowance: "vibe" }),
        { MISTRAL_API_KEY: "test-key" },
      ).pipe(
        Effect.provideService(HttpClient.HttpClient, accountClient()),
        Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, versionSpawner(launches)),
        Effect.provide(NodeCrypto.layer),
      );
      assert.deepEqual(launches, ["vibe-acp"]);
      assert.equal(snapshot.status, "ready");
      assert.equal(snapshot.message?.includes(VIBE_SPEND_STATUS), true);
      const vibe = snapshot.usageLimits?.windows.find((window) => window.id === "vibe");
      assert.equal(vibe?.spendPool, "vibe");
      assert.equal(vibe?.modelIds, undefined);
      assert.deepEqual(
        snapshot.models.map((model) => model.slug),
        ["default"],
      );
    }),
  );
});
