import {
  EnvironmentId,
  ProviderDriverKind,
  ProviderInstanceId,
  type FleetOperationInteraction,
  type FleetOperationResponse,
  type ProviderAuthInteraction,
  type ProviderAuthResponse,
  type ProviderAuthStartInput,
} from "@t3tools/contracts";
import {
  FAKE_FLEET_ALPHA,
  FAKE_FLEET_HOST_RECORDS,
  FAKE_FLEET_MEMBERS,
} from "@t3tools/shared/fleetFixtures";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";

import {
  fleetViewModel,
  useBurnRoutes,
  useFleetOperation,
  useProviderSignIn,
  type FleetPlatformAdapter,
  type FleetRpc,
} from "./index.ts";
import { makeFakeFleetRpc } from "./testing/fakeFleetRpc.ts";

const CODEX = ProviderInstanceId.make("codex");
const PROOF = { approval: "fake-approval" };

const answer = (interaction: ProviderAuthInteraction): ProviderAuthResponse => {
  switch (interaction.type) {
    case "code":
      return { type: "code", value: "123456" };
    case "credentials":
      return { type: "credentials", values: { apiKey: "test-key" } };
    case "terminal":
      return { type: "terminal", data: "\r" };
    default:
      return { type: "browser", action: "accept" };
  }
};

const answerFleet = (interaction: FleetOperationInteraction): FleetOperationResponse =>
  interaction.type === "provider-auth"
    ? { type: "provider-auth", response: answer(interaction.interaction) }
    : { type: "approval", approved: true };

const platform = (opened: Array<string>, captureLoopback = false): FleetPlatformAdapter => ({
  openUrl: (url) =>
    Effect.sync(() => {
      opened.push(url);
    }),
  ...(captureLoopback
    ? { captureLoopback: () => Effect.succeed("http://127.0.0.1:1455/auth/callback") }
    : {}),
  CodeEntry: "code-field",
});

const recordingStarts = (rpc: FleetRpc, starts: Array<ProviderAuthStartInput>): FleetRpc => ({
  ...rpc,
  providerAuth: {
    ...rpc.providerAuth,
    start: (environmentId, input) =>
      Effect.suspend(() => {
        starts.push(input);
        return rpc.providerAuth.start(environmentId, input);
      }),
  },
});

describe("useProviderSignIn", () => {
  it.effect("asks for a code field instead of a terminal and opens each step's page", () =>
    Effect.gen(function* () {
      const starts: Array<ProviderAuthStartInput> = [];
      const opened: Array<string> = [];
      const rpc = recordingStarts(yield* makeFakeFleetRpc, starts);
      // A new model per call, as a client that rebuilds it on every render gets.
      const signIn = () => useProviderSignIn(rpc, platform(opened), FAKE_FLEET_ALPHA, CODEX);

      let state = yield* signIn().start();
      expect(starts).toEqual([
        {
          instanceId: CODEX,
          callbackMode: "server",
          interactionKinds: ["browser", "deviceCode", "credentials", "code"],
        },
      ]);
      expect(opened).toEqual(["https://provider.example/sign-in"]);

      const walked: Array<string> = [];
      for (let step = 0; step < 8 && state.interaction; step++) {
        walked.push(state.interaction.type);
        state = yield* signIn().respond(state.interaction.id, answer(state.interaction));
      }
      expect(walked).toEqual(["browser", "code", "deviceCode", "credentials"]);
      expect(state.phase).toBe("succeeded");
      // The code step shares the browser step's page, which is already open.
      expect(opened).toEqual([
        "https://provider.example/sign-in",
        "https://provider.example/device",
      ]);
      expect(Option.getOrUndefined(yield* Stream.runHead(signIn().state))?.phase).toBe("succeeded");
    }),
  );

  it.effect("takes the callback itself where the platform captures loopback, and cancels", () =>
    Effect.gen(function* () {
      const starts: Array<ProviderAuthStartInput> = [];
      const rpc = recordingStarts(yield* makeFakeFleetRpc, starts);
      const signIn = useProviderSignIn(rpc, platform([], true), FAKE_FLEET_ALPHA, CODEX);
      const early = yield* Effect.flip(signIn.respond("fake-code", { type: "code", value: "1" }));
      expect(early.reason).toBe("invalid");

      const started = yield* signIn.start("chatgpt");
      expect(starts.map((input) => [input.methodId, input.callbackMode])).toEqual([
        ["chatgpt", "client"],
      ]);
      const cancelled = yield* signIn.cancel(started.flowId!);
      expect([cancelled.phase, cancelled.interaction]).toEqual(["cancelled", null]);

      yield* signIn.start("chatgpt");
      const completed = yield* signIn.complete("http://127.0.0.1:1455/auth/callback?code=fake");
      expect(completed.phase).toBe("succeeded");
    }),
  );
});

describe("useFleetOperation", () => {
  it.effect("walks a credential.propagate operation to succeeded by answering each step", () =>
    Effect.gen(function* () {
      const rpc = yield* makeFakeFleetRpc;
      const key = yield* rpc.registerApprovalKey(FAKE_FLEET_ALPHA, {
        jwk: { kty: "EC", crv: "P-256", x: "fake-x", y: "fake-y" },
      });
      expect(key).toEqual({ keyId: "fake-key-1" });
      const started = yield* rpc.startOperation(FAKE_FLEET_ALPHA, {
        request: { kind: "credential.propagate", instanceId: CODEX, methodId: "api-key" },
        proof: PROOF,
      });
      expect(started.id).toBe("fake-op-1");
      const operation = useFleetOperation(rpc, started.coordinator, started.id);

      let current = started;
      const answered: Array<string> = [];
      for (let step = 0; step < 8 && current.phase === "running"; step++) {
        const waiting = Object.entries(current.hosts).find(([, host]) => host.interaction);
        const interaction = waiting?.[1].interaction;
        if (waiting === undefined || interaction === undefined) break;
        answered.push(
          interaction.type === "provider-auth" ? interaction.interaction.type : interaction.type,
        );
        current = yield* operation.respond(
          EnvironmentId.make(waiting[0]),
          interaction.id,
          answerFleet(interaction),
        );
      }
      expect(answered).toEqual(["browser", "code", "deviceCode", "credentials", "terminal"]);
      expect(current.phase).toBe("succeeded");
      expect(Object.values(current.hosts).map((host) => host.phase)).toEqual([
        "succeeded",
        "succeeded",
        "succeeded",
      ]);
      expect(Option.getOrUndefined(yield* Stream.runHead(operation.state))?.phase).toBe(
        "succeeded",
      );
    }),
  );

  it.effect("streams the seeded partial operation and cancels the running one", () =>
    Effect.gen(function* () {
      const rpc = yield* makeFakeFleetRpc;
      const partial = useFleetOperation(rpc, FAKE_FLEET_ALPHA, "fake-op-partial");
      expect(Option.getOrUndefined(yield* Stream.runHead(partial.state))?.phase).toBe("partial");

      const running = useFleetOperation(rpc, FAKE_FLEET_ALPHA, "fake-op-running");
      expect((yield* running.cancel).phase).toBe("cancelled");
      const unknown = yield* Effect.flip(useFleetOperation(rpc, FAKE_FLEET_ALPHA, "nope").cancel);
      expect(unknown.reason).toBe("not-found");
    }),
  );
});

describe("useBurnRoutes", () => {
  it.effect("lists a subscription's routes and sets one up with a route.setup operation", () =>
    Effect.gen(function* () {
      const rpc = yield* makeFakeFleetRpc;
      const routes = useBurnRoutes(rpc, FAKE_FLEET_ALPHA, CODEX);

      const listed = Option.getOrThrow(yield* Stream.runHead(routes.routes));
      expect(
        listed.map((route) => [route.id, route.kind, route.credentialScope, route.selectable]),
      ).toEqual([
        ["plan", "plan", "fleet-brokered", true],
        ["included-api", "included-api", "fleet-brokered", false],
      ]);

      const setUp = yield* routes.setUp("included-api", PROOF);
      expect([setUp.kind, setUp.request]).toEqual([
        "route.setup",
        { kind: "route.setup", instanceId: CODEX, routeId: "included-api" },
      ]);
      const byDefault = yield* routes.useByDefault("plan", PROOF);
      expect(byDefault.request).toEqual({
        kind: "route.setup",
        instanceId: CODEX,
        routeId: "plan",
        makeDefault: true,
      });
    }),
  );
});

describe("fleetViewModel", () => {
  it.effect("gives a row per host and groups agents by driver", () =>
    Effect.gen(function* () {
      const rpc = yield* makeFakeFleetRpc;
      const { members } = yield* rpc.members(FAKE_FLEET_ALPHA);
      const records = yield* Effect.forEach(members, (member) =>
        rpc.hostRecord(FAKE_FLEET_ALPHA, { environmentId: member.environmentId }),
      );
      const view = fleetViewModel(members, records);

      expect(view.hosts.map(({ member, record }) => [member.name, record?.name])).toEqual([
        ["alpha", "alpha"],
        ["beta", "beta"],
        ["gamma", "gamma"],
      ]);
      expect(
        view.agents.map(({ driver, hosts }) => [
          driver,
          hosts.map(({ provider }) => provider?.instanceId ?? null),
        ]),
      ).toEqual([
        ["claudeAgent", ["claudeAgent", "claudeAgent", "claudeAgent"]],
        ["codex", ["codex", "codex", "codex"]],
        ["mistral", [null, "mistral", null]],
        ["cursor", ["cursor", null, null]],
      ]);
      expect(view.repairs.map((repair) => repair.kind)).toEqual([
        "provider.version",
        "provider.auth",
        "provider.auth",
        "provider.missing",
      ]);

      expect((yield* rpc.hostRecord(FAKE_FLEET_ALPHA, {})).environmentId).toBe(FAKE_FLEET_ALPHA);
      const missing = yield* Effect.flip(
        rpc.hostRecord(FAKE_FLEET_ALPHA, { environmentId: EnvironmentId.make("fake-host-nope") }),
      );
      expect(missing.reason).toBe("not-found");
      const packet = yield* rpc.prepareRepair(FAKE_FLEET_ALPHA, {
        descriptor: view.repairs[0]!,
        scope: "host",
      });
      expect(packet.projectRef).toEqual({ kind: "scratch", environmentId: FAKE_FLEET_ALPHA });
    }),
  );

  it("leaves out an agent no host runs, such as the retired Grok driver", () => {
    const retired = {
      instanceId: ProviderInstanceId.make("grok"),
      driver: ProviderDriverKind.make("grok"),
      enabled: false,
      installed: false,
      auth: { status: "unknown" as const },
    };
    const notInstalled = {
      ...retired,
      instanceId: ProviderInstanceId.make("muse"),
      driver: ProviderDriverKind.make("muse"),
      enabled: true,
    };
    const records = FAKE_FLEET_HOST_RECORDS.map((record) => ({
      ...record,
      providers: [...record.providers, retired, notInstalled],
    }));
    const drivers = fleetViewModel(FAKE_FLEET_MEMBERS, records).agents.map(({ driver }) => driver);
    expect(drivers).not.toContain("grok");
    expect(drivers).not.toContain("muse");
    expect(drivers).toContain("codex");
  });
});
