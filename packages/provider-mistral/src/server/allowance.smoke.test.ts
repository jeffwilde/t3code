import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as HttpClient from "effect/http/HttpClient";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";

import { MistralSettings } from "../settings.ts";
import { mistralBudgetsToWindows } from "./billing.ts";
import { NO_STUDIO_KEY, VIBE_SIGN_IN_FOR_USAGE, checkMistralProviderStatus } from "./status.ts";

const decodeSettings = Schema.decodeUnknownSync(MistralSettings);

const CAPTURED_BUDGET = {
  vibe_budget: {
    usage_percentage: 0,
    initial_budget: 300,
    currency: "USD",
    reset_at: "2027-01-01T00:00:00Z",
    payg_enabled: false,
  },
  api_budget: {
    usage_percentage: 10,
    initial_budget: 30,
    currency: "USD",
    reset_at: "2027-01-01T00:00:00Z",
    payg_enabled: false,
  },
  usage_percentage: 10,
  initial_budget: 30,
  currency: "USD",
  reset_at: "2027-01-01T00:00:00Z",
};

function refusingClient() {
  return HttpClient.make(() => Effect.die("no-credentials smoke must not call the account API"));
}

function versionSpawner(launches: string[]) {
  return ChildProcessSpawner.make((command) => {
    if (ChildProcess.isStandardCommand(command)) launches.push(command.command);
    return Effect.succeed(
      ChildProcessSpawner.makeHandle({
        pid: ChildProcessSpawner.ProcessId(1),
        exitCode: Effect.succeed(ChildProcessSpawner.ExitCode(0)),
        exitStatus: Effect.succeed({
          _tag: "Exited",
          code: ChildProcessSpawner.ExitCode(0),
        }),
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

describe("Mistral allowance smoke", () => {
  it("decodes a synthetic API configuration, on by default and off when told", () => {
    const synthetic = decodeSettings({
      enabled: true,
      allowance: "api",
      binaryPath: "/opt/synthetic/vibe-acp",
    });
    assert.equal(synthetic.enabled, true);
    assert.equal(synthetic.allowance, "api");
    assert.equal(synthetic.binaryPath, "/opt/synthetic/vibe-acp");
    const defaults = decodeSettings({});
    assert.equal(defaults.enabled, true);
    assert.equal(decodeSettings({ enabled: false }).enabled, false);
    assert.equal(defaults.allowance, "vibe");
  });

  it("splits the captured budget into separate Vibe and API meters", () => {
    const windows = mistralBudgetsToWindows(CAPTURED_BUDGET, {
      apiModelIds: ["mistral/codestral-2508"],
    });
    assert.deepEqual(windows.map((window) => window.id).toSorted(), ["api", "vibe"]);
    const vibe = windows.find((window) => window.id === "vibe");
    const api = windows.find((window) => window.id === "api");
    assert.equal(vibe?.spendPool, "vibe");
    assert.equal(vibe?.label, "Included Vibe usage");
    assert.equal(vibe?.remainingAmount, 300);
    assert.equal(vibe?.allowanceAmount, 300);
    assert.equal(vibe?.modelIds, undefined);
    assert.equal(api?.spendPool, "api");
    assert.equal(api?.label, "Included API usage");
    assert.equal(api?.remainingAmount, 27);
    assert.equal(api?.allowanceAmount, 30);
    assert.equal(api?.currency, "USD");
    assert.deepEqual(api?.modelIds, ["mistral/codestral-2508"]);
  });

  it.effect("reports API mode without credentials and does not spawn or call the network", () =>
    Effect.gen(function* () {
      const snapshot = yield* checkMistralProviderStatus(
        decodeSettings({ enabled: true, allowance: "api", binaryPath: "/opt/synthetic/vibe-acp" }),
        {},
      ).pipe(
        Effect.provideService(HttpClient.HttpClient, refusingClient()),
        Effect.provideService(
          ChildProcessSpawner.ChildProcessSpawner,
          ChildProcessSpawner.make(() => Effect.die("API allowance must not spawn")),
        ),
        Effect.provide(NodeCrypto.layer),
        Effect.provide(NodeServices.layer),
      );
      assert.equal(snapshot.status, "error");
      assert.equal(snapshot.installed, false);
      assert.equal(snapshot.auth.status, "unauthenticated");
      assert.equal(snapshot.message?.includes(NO_STUDIO_KEY), true);
      assert.equal(snapshot.usageLimits, undefined);
    }),
  );

  it.effect("reports Vibe mode without credentials after the version probe only", () =>
    Effect.gen(function* () {
      const launches: string[] = [];
      const snapshot = yield* checkMistralProviderStatus(
        decodeSettings({ enabled: true, allowance: "vibe", binaryPath: "/opt/synthetic/vibe-acp" }),
        {},
      ).pipe(
        Effect.provideService(HttpClient.HttpClient, refusingClient()),
        Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, versionSpawner(launches)),
        Effect.provide(NodeCrypto.layer),
        Effect.provide(NodeServices.layer),
      );
      assert.deepEqual(
        launches,
        process.platform === "darwin"
          ? ["/opt/synthetic/vibe-acp", "/opt/synthetic/vibe-acp", "/usr/bin/security"]
          : ["/opt/synthetic/vibe-acp", "/opt/synthetic/vibe-acp"],
      );
      assert.equal(snapshot.status, "warning");
      assert.equal(snapshot.auth.status, "unknown");
      assert.equal(snapshot.setup?.canAuthenticate, true);
      assert.equal(snapshot.usageLimits?.unavailable?.reason, "probeFailed");
      assert.equal(snapshot.usageLimits?.unavailable?.message, VIBE_SIGN_IN_FOR_USAGE);
      assert.equal(snapshot.message?.includes(NO_STUDIO_KEY), false);
      assert.equal(snapshot.message?.includes(VIBE_SIGN_IN_FOR_USAGE), true);
      assert.deepEqual(
        snapshot.usageLimits?.routes?.map((route) => [route.id, route.setup]),
        [
          ["vibe", { state: "needs-setup", methodId: "browser-auth-delegated" }],
          ["api", { state: "needs-setup", methodId: "studio-api-key" }],
        ],
      );
      assert.deepEqual(
        snapshot.models.map((model) => model.slug),
        ["default"],
      );
    }),
  );
});
