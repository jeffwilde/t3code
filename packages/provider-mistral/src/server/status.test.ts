import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, beforeEach, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";

import { MistralSettings } from "../settings.ts";
import { API_SPEND_STATUS, VIBE_SPEND_STATUS } from "../testing.ts";
import { NO_STUDIO_KEY, VIBE_API_KEY_READ, checkMistralProviderStatus } from "./status.ts";
import { forgetVibeAuthStatus } from "./vibeAuthProbe.ts";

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

const SIGNED_IN_AUTH = [
  JSON.stringify({
    jsonrpc: "2.0",
    id: 1,
    result: {
      protocolVersion: 1,
      agentCapabilities: { loadSession: true },
      authMethods: [{ id: "browser-auth-delegated", name: "Sign in through Mistral AI Studio" }],
    },
  }),
  JSON.stringify({
    jsonrpc: "2.0",
    id: 2,
    result: {
      authenticated: true,
      authState: "os_keyring",
      signOutAvailable: true,
      customDomain: null,
      customDomainLocked: false,
      configError: null,
    },
  }),
].join("\n");

function versionSpawner(launches: string[], authStdout = "vibe-acp 3.1.5\n") {
  return ChildProcessSpawner.make((command) => {
    if (ChildProcess.isStandardCommand(command)) launches.push(command.command);
    const version = ChildProcess.isStandardCommand(command) && command.args.includes("--version");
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
        stdout: Stream.encodeText(Stream.make(version ? "vibe-acp 3.1.5\n" : authStdout)),
        stderr: Stream.empty,
        all: Stream.empty,
        getInputFd: () => Sink.drain,
        getOutputFd: () => Stream.empty,
      }),
    );
  });
}

describe("Mistral provider status", () => {
  beforeEach(forgetVibeAuthStatus);

  it.effect("reuses the Vibe sign-in status instead of asking Vibe on every refresh", () =>
    Effect.gen(function* () {
      const launches: string[] = [];
      const check = checkMistralProviderStatus(
        decodeSettings({ enabled: true, allowance: "vibe" }),
        {},
        undefined,
      ).pipe(
        Effect.provideService(HttpClient.HttpClient, accountClient()),
        Effect.provideService(
          ChildProcessSpawner.ChildProcessSpawner,
          versionSpawner(launches, SIGNED_IN_AUTH),
        ),
        Effect.provide(NodeCrypto.layer),
        Effect.provide(NodeServices.layer),
      );
      yield* check;
      yield* check;
      yield* check;
      // One --version per refresh, one status probe for all three.
      // Darwin also asks the keychain once per refresh, and the mock returns no key.
      const securityPerCheck = process.platform === "darwin" ? 1 : 0;
      assert.equal(launches.length, 4 + 3 * securityPerCheck);
      forgetVibeAuthStatus();
      yield* check;
      assert.equal(launches.length, 6 + 4 * securityPerCheck);
    }),
  );

  it.effect("names the API pool and does not spawn vibe-acp", () =>
    Effect.gen(function* () {
      const snapshot = yield* checkMistralProviderStatus(
        decodeSettings({ enabled: true, allowance: "api" }),
        {},
        "test-key",
      ).pipe(
        Effect.provideService(HttpClient.HttpClient, accountClient()),
        Effect.provideService(
          ChildProcessSpawner.ChildProcessSpawner,
          ChildProcessSpawner.make(() => Effect.die("API allowance must not spawn a process")),
        ),
        Effect.provide(NodeCrypto.layer),
        Effect.provide(NodeServices.layer),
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
      assert.equal(api?.routeId, "api");
      assert.deepEqual(
        snapshot.usageLimits?.routes?.map((route) => [route.id, route.kind, route.setup.state]),
        [["api", "via-harness", "ready"]],
      );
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
        {},
        "test-key",
      ).pipe(
        Effect.provideService(HttpClient.HttpClient, accountClient()),
        Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, versionSpawner(launches)),
        Effect.provide(NodeCrypto.layer),
        Effect.provide(NodeServices.layer),
      );
      assert.deepEqual(launches, ["vibe-acp", "vibe-acp"]);
      assert.equal(snapshot.status, "warning");
      assert.equal(snapshot.auth.status, "unknown");
      assert.equal(snapshot.message?.includes(VIBE_SPEND_STATUS), true);
      assert.equal(snapshot.message?.includes(VIBE_API_KEY_READ), true);
      const vibe = snapshot.usageLimits?.windows.find((window) => window.id === "vibe");
      assert.equal(vibe?.spendPool, "vibe");
      assert.equal(vibe?.modelIds, undefined);
      assert.deepEqual(
        snapshot.models.map((model) => model.slug),
        ["default"],
      );
    }),
  );

  it.effect("treats an OS keyring report as the Vibe subscription, not the API key", () =>
    Effect.gen(function* () {
      const launches: string[] = [];
      const snapshot = yield* checkMistralProviderStatus(
        decodeSettings({ enabled: true, allowance: "vibe" }),
        {},
        "test-key",
      ).pipe(
        Effect.provideService(HttpClient.HttpClient, accountClient()),
        Effect.provideService(
          ChildProcessSpawner.ChildProcessSpawner,
          versionSpawner(launches, `${SIGNED_IN_AUTH}\n`),
        ),
        Effect.provide(NodeCrypto.layer),
        Effect.provide(NodeServices.layer),
      );
      assert.equal(snapshot.status, "ready");
      assert.equal(snapshot.auth.status, "authenticated");
      assert.equal(snapshot.auth.type, "vibe_subscription");
      assert.equal(snapshot.auth.label, "Mistral Vibe account");
      assert.equal(snapshot.auth.canLogout, true);
      assert.deepEqual(
        snapshot.usageLimits?.routes?.map((route) => [
          route.id,
          route.setup.state,
          route.selectable,
        ]),
        [
          ["vibe", "ready", true],
          ["api", "ready", true],
        ],
      );
      assert.equal(snapshot.message?.includes("OS keyring"), true);
      assert.equal(snapshot.message?.includes(VIBE_API_KEY_READ), true);
      assert.equal(
        snapshot.usageLimits?.windows.find((window) => window.id === "vibe")?.spendPool,
        "vibe",
      );
      assert.equal(
        snapshot.usageLimits?.windows.find((window) => window.id === "api")?.spendPool,
        "api",
      );
    }),
  );

  it.effect("offers Studio sign-in for an unsigned Vibe host and does not use the API key", () =>
    Effect.gen(function* () {
      const launches: string[] = [];
      const unsigned = [
        JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          result: {
            protocolVersion: 1,
            agentCapabilities: { loadSession: true },
            authMethods: [
              { id: "browser-auth-delegated", name: "Sign in through Mistral AI Studio" },
            ],
          },
        }),
        JSON.stringify({
          jsonrpc: "2.0",
          id: 2,
          result: {
            authenticated: false,
            authState: "signed_out",
            signOutAvailable: false,
          },
        }),
      ].join("\n");
      const snapshot = yield* checkMistralProviderStatus(
        decodeSettings({ enabled: true, allowance: "vibe" }),
        {},
        "test-key",
      ).pipe(
        Effect.provideService(HttpClient.HttpClient, accountClient()),
        Effect.provideService(
          ChildProcessSpawner.ChildProcessSpawner,
          versionSpawner(launches, `${unsigned}\n`),
        ),
        Effect.provide(NodeCrypto.layer),
        Effect.provide(NodeServices.layer),
      );
      assert.deepEqual(launches, ["vibe-acp", "vibe-acp"]);
      assert.equal(snapshot.auth.status, "unauthenticated");
      assert.equal(snapshot.auth.type, "vibe_subscription");
      assert.equal(snapshot.setup?.canAuthenticate, true);
      assert.equal(snapshot.message?.includes("Sign in through Mistral AI Studio."), true);
      assert.equal(snapshot.message?.includes("did not advertise"), false);
      assert.equal(snapshot.message?.includes(VIBE_API_KEY_READ), true);
    }),
  );

  it.effect("reads both included pools from the Vibe sign-in when no Studio key is stored", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const home = yield* fileSystem.makeTempDirectory({ prefix: "t3-mistral-vibe-" });
      yield* Effect.addFinalizer(() =>
        fileSystem.remove(home, { recursive: true }).pipe(Effect.ignore),
      );
      const vibeHome = path.join(home, ".vibe");
      yield* fileSystem.makeDirectory(vibeHome, { recursive: true });
      const vibeKey = "test-only-vibe-key-00000001";
      yield* fileSystem.writeFileString(
        path.join(vibeHome, ".env"),
        `MISTRAL_API_KEY='${vibeKey}'\n`,
      );
      const presented: string[] = [];
      const client = HttpClient.make((request) => {
        const header = request.headers["x-api-key"];
        if (header !== undefined) presented.push(header);
        const body = request.url.endsWith("/billing/budget")
          ? BUDGET
          : request.url.endsWith("/billing/subscription")
            ? SUBSCRIPTION
            : MODELS;
        return Effect.succeed(HttpClientResponse.fromWeb(request, Response.json(body)));
      });
      const snapshot = yield* checkMistralProviderStatus(
        decodeSettings({ enabled: true, allowance: "vibe" }),
        {},
        undefined,
        home,
      ).pipe(
        Effect.provideService(HttpClient.HttpClient, client),
        Effect.provideService(
          ChildProcessSpawner.ChildProcessSpawner,
          versionSpawner([], `${SIGNED_IN_AUTH}\n`),
        ),
        Effect.provide(NodeCrypto.layer),
        Effect.provide(NodeServices.layer),
      );
      assert.equal(presented.length > 0, true);
      assert.equal(
        presented.every((key) => key === vibeKey),
        true,
      );
      assert.equal(snapshot.message?.includes(NO_STUDIO_KEY), false);
      assert.equal(snapshot.message?.includes(VIBE_API_KEY_READ), false);
      const vibe = snapshot.usageLimits?.windows.find((window) => window.id === "vibe");
      const api = snapshot.usageLimits?.windows.find((window) => window.id === "api");
      assert.equal(vibe?.label, "Included Vibe usage");
      assert.equal(vibe?.allowanceAmount, 300);
      assert.equal(api?.label, "Included API usage");
      assert.equal(api?.allowanceAmount, 30);
      assert.equal(api?.currency, "USD");
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});
