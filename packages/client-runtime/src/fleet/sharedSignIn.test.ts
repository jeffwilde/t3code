import {
  ProviderInstanceId,
  type EnvironmentId,
  type FleetOperationRequest,
  type ProviderAuthMethod,
} from "@t3tools/contracts";
import {
  FAKE_FLEET_ALPHA,
  FAKE_FLEET_HOST_RECORDS,
  FAKE_FLEET_MEMBERS,
} from "@t3tools/shared/fleetFixtures";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Option from "effect/Option";

import { fleetViewModel } from "./index.ts";
import { fleetSignInPlan, shareWhenSignedIn } from "./sharedSignIn.ts";
import { makeFakeFleetRpc } from "./testing/fakeFleetRpc.ts";

const FAKE_FLEET_BETA = FAKE_FLEET_MEMBERS[1]!.environmentId;
const FAKE_FLEET_GAMMA = FAKE_FLEET_MEMBERS[2]!.environmentId;
const CLAUDE = ProviderInstanceId.make("claudeAgent");
const CODEX = ProviderInstanceId.make("codex");

const method = (id: string, fields: Partial<ProviderAuthMethod> = {}): ProviderAuthMethod => ({
  id,
  name: id,
  description: null,
  type: "agent",
  remoteCapable: true,
  ...fields,
});
const HOST_LOGIN = method("claude-host-login", { credentialScope: "per-host" });
const SETUP_TOKEN = method("claude-setup-token", {
  credentialScope: "fleet-replicable",
  preferred: true,
});

const view = fleetViewModel(FAKE_FLEET_MEMBERS, FAKE_FLEET_HOST_RECORDS);
const hostsOf = (driver: string) => view.agents.find((agent) => agent.driver === driver)!.hosts;

describe("fleetSignInPlan", () => {
  it("signs in once on the coordinator and shares with every host that runs the agent", () => {
    const plan = fleetSignInPlan({
      coordinator: FAKE_FLEET_ALPHA,
      instanceId: CLAUDE,
      methods: [HOST_LOGIN, SETUP_TOKEN],
      hosts: hostsOf("claudeAgent"),
    });
    expect(plan).toEqual({
      kind: "shared",
      signInHost: FAKE_FLEET_ALPHA,
      method: SETUP_TOKEN,
      request: {
        kind: "credential.propagate",
        instanceId: CLAUDE,
        methodId: "claude-setup-token",
        mode: "fleet-replicable",
        replace: true,
      },
      // gamma has Claude turned off and not installed: nothing to share with there.
      targets: [FAKE_FLEET_ALPHA, FAKE_FLEET_BETA],
    });
  });

  it("shares a route's API key with the same hosts when that method is asked for", () => {
    const apiKey = method("included-api-key", {
      type: "credentials",
      credentialScope: "fleet-replicable",
    });
    const plan = fleetSignInPlan({
      coordinator: FAKE_FLEET_ALPHA,
      instanceId: CLAUDE,
      methods: [HOST_LOGIN, SETUP_TOKEN, apiKey],
      methodId: "included-api-key",
      hosts: hostsOf("claudeAgent"),
    });
    expect(plan.kind === "shared" && plan.method).toEqual(apiKey);
    expect(plan.kind === "shared" && plan.request.methodId).toBe("included-api-key");
    expect(plan.kind === "shared" && plan.targets).toEqual([FAKE_FLEET_ALPHA, FAKE_FLEET_BETA]);
    // A method the host does not offer, or cannot share, is no plan.
    expect(
      fleetSignInPlan({
        coordinator: FAKE_FLEET_ALPHA,
        instanceId: CLAUDE,
        methods: [HOST_LOGIN],
        methodId: "claude-host-login",
        hosts: hostsOf("claudeAgent"),
      }),
    ).toEqual({ kind: "per-host" });
  });

  it("brokers Codex to all three hosts", () => {
    const plan = fleetSignInPlan({
      coordinator: FAKE_FLEET_ALPHA,
      instanceId: CODEX,
      methods: [method("chatgpt-device-code", { credentialScope: "fleet-brokered" })],
      hosts: hostsOf("codex"),
    });
    expect(plan.kind === "shared" && plan.targets).toEqual([
      FAKE_FLEET_ALPHA,
      FAKE_FLEET_BETA,
      FAKE_FLEET_GAMMA,
    ]);
    expect(plan.kind === "shared" && plan.request.mode).toBe("fleet-brokered");
  });

  it("falls back to signing in host by host when nothing can be shared", () => {
    expect(
      fleetSignInPlan({
        coordinator: FAKE_FLEET_ALPHA,
        instanceId: CLAUDE,
        methods: [HOST_LOGIN],
        hosts: hostsOf("claudeAgent"),
      }),
    ).toEqual({ kind: "per-host" });
    // The coordinator holds a shared credential, so it must run the agent itself.
    expect(
      fleetSignInPlan({
        coordinator: FAKE_FLEET_GAMMA,
        instanceId: CLAUDE,
        methods: [SETUP_TOKEN],
        hosts: hostsOf("claudeAgent"),
      }),
    ).toEqual({ kind: "per-host" });
  });
});

describe("shareWhenSignedIn", () => {
  const plan = fleetSignInPlan({
    coordinator: FAKE_FLEET_ALPHA,
    instanceId: CLAUDE,
    methods: [HOST_LOGIN, SETUP_TOKEN],
    hosts: hostsOf("claudeAgent"),
  });
  if (plan.kind !== "shared") throw new Error("expected a shared plan");

  it.effect("starts one credential.propagate for the plan's hosts once the sign-in succeeds", () =>
    Effect.gen(function* () {
      const rpc = yield* makeFakeFleetRpc;
      const shared: Array<{ request: FleetOperationRequest; hosts: ReadonlyArray<EnvironmentId> }> =
        [];
      const started = yield* rpc.providerAuth.start(FAKE_FLEET_ALPHA, {
        instanceId: CLAUDE,
        methodId: plan.method.id,
      });
      const fiber = yield* Effect.forkChild(
        shareWhenSignedIn(rpc, plan, started.flowId, (request, hosts) => {
          shared.push({ request, hosts });
          return rpc.startOperation(FAKE_FLEET_ALPHA, {
            request,
            proof: { approval: "fake-approval" },
            hosts,
          });
        }),
      );
      yield* Effect.yieldNow;
      expect(shared).toEqual([]);

      yield* rpc.providerAuth.complete(FAKE_FLEET_ALPHA, {
        instanceId: CLAUDE,
        flowId: started.flowId!,
        callbackUrl: "http://127.0.0.1:1455/auth/callback?code=x",
      });
      const operation = yield* Fiber.join(fiber);

      expect(shared).toEqual([
        { request: plan.request, hosts: [FAKE_FLEET_ALPHA, FAKE_FLEET_BETA] },
      ]);
      expect(Option.getOrThrow(operation).request.kind).toBe("credential.propagate");
      expect(Object.keys(Option.getOrThrow(operation).hosts).toSorted()).toEqual(
        [FAKE_FLEET_ALPHA, FAKE_FLEET_BETA].toSorted(),
      );
    }),
  );

  // Live rc6: the phone left for the browser, came back, and its subscription first saw the flow
  // it started already "succeeded". That state was taken for a leftover, so nothing was shared.
  it.effect("shares a sign-in that finished while the phone was away", () =>
    Effect.gen(function* () {
      const rpc = yield* makeFakeFleetRpc;
      let shares = 0;
      const started = yield* rpc.providerAuth.start(FAKE_FLEET_ALPHA, {
        instanceId: CLAUDE,
        methodId: plan.method.id,
      });
      yield* rpc.providerAuth.complete(FAKE_FLEET_ALPHA, {
        instanceId: CLAUDE,
        flowId: started.flowId!,
        callbackUrl: "http://127.0.0.1:1455/auth/callback?code=x",
      });
      const result = yield* shareWhenSignedIn(rpc, plan, started.flowId, () =>
        Effect.sync(() => (shares += 1)),
      ).pipe(Effect.timeout("1 second"));
      expect(Option.isSome(result)).toBe(true);
      expect(shares).toBe(1);
    }),
  );

  it.effect("shares nothing when the sign-in is cancelled", () =>
    Effect.gen(function* () {
      const rpc = yield* makeFakeFleetRpc;
      let shares = 0;
      const started = yield* rpc.providerAuth.start(FAKE_FLEET_ALPHA, { instanceId: CLAUDE });
      const fiber = yield* Effect.forkChild(
        shareWhenSignedIn(rpc, plan, started.flowId, () => Effect.sync(() => (shares += 1))),
      );
      yield* Effect.yieldNow;
      yield* rpc.providerAuth.cancel(FAKE_FLEET_ALPHA, {
        instanceId: CLAUDE,
        flowId: started.flowId!,
      });
      expect(Option.isNone(yield* Fiber.join(fiber))).toBe(true);
      expect(shares).toBe(0);
    }),
  );
});
