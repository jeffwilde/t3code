import { assert, it } from "@effect/vitest";
import {
  AuthOrchestrationReadScope,
  AuthSettingsWriteScope,
  ProviderDriverKind,
  ProviderInstanceId,
  resolveProviderInstanceEnabled,
  type EnvironmentId,
  type FleetOperation,
  type FleetOperationRequest,
} from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";

import {
  joinAttachedHosts,
  type FleetApprover,
  type FleetJoinRpc,
} from "../../../../packages/client-runtime/src/fleet/joinAttachedHosts.ts";
import * as ServerSettings from "../serverSettings.ts";
import {
  approvalPayload,
  identityOf,
  makeTestHost,
  makeTestOwner,
  onHost,
  type TestHost,
  type TestHostOptions,
  type TestOwner,
} from "./fleet.testkit.ts";
import type { FleetApprovalPayload } from "./fleetApproval.ts";
import * as FleetApprovalKeys from "./FleetApprovalKeys.ts";
import * as FleetChangePolicyStore from "./FleetChangePolicyStore.ts";
import * as FleetDelivery from "./FleetDelivery.ts";
import * as FleetHostRecords from "./FleetHostRecords.ts";
import * as FleetMembership from "./FleetMembership.ts";
import * as FleetOperations from "./FleetOperations.ts";
import { InProcessFleetNetwork } from "./FleetTransport.ts";

type HostName = "alpha" | "beta" | "gamma";

const nowSeconds = Clock.currentTimeMillis.pipe(Effect.map((ms) => Math.floor(ms / 1_000)));

const threeHosts = (options: Partial<Record<HostName, Partial<TestHostOptions>>> = {}) =>
  Effect.gen(function* () {
    const network = new InProcessFleetNetwork();
    const alpha = yield* makeTestHost(network, { name: "alpha", ...options.alpha });
    const beta = yield* makeTestHost(network, { name: "beta", ...options.beta });
    const gamma = yield* makeTestHost(network, { name: "gamma", ...options.gamma });
    return { network, alpha, beta, gamma, all: [alpha, beta, gamma] as const };
  });

const pairAll = (owner: TestOwner, hosts: ReadonlyArray<TestHost>) =>
  Effect.forEach(hosts, (host) => owner.pair(host), { discard: true });

/** Waits, through the operation's own stream, until no host is still pending or running. */
const settled = (host: TestHost, operationId: string) =>
  onHost(
    host,
    Effect.gen(function* () {
      const operations = yield* FleetOperations.FleetOperations;
      const last = yield* operations.subscribe(operationId).pipe(
        Stream.takeUntil((operation) =>
          Object.values(operation.hosts).every(
            (row) => row.phase !== "pending" && row.phase !== "running",
          ),
        ),
        Stream.runLast,
      );
      return Option.getOrThrow(last);
    }),
  );

const start = (coordinator: TestHost, request: FleetOperationRequest, approval: string) =>
  onHost(
    coordinator,
    Effect.flatMap(FleetOperations.FleetOperations, (operations) =>
      operations.start({ request, proof: { approval } }),
    ),
  );

const deliver = (host: TestHost, approval: string) =>
  onHost(
    host,
    Effect.flatMap(FleetDelivery.FleetDelivery, (delivery) =>
      delivery.deliver({ _tag: "approval", approval }),
    ),
  );

const instanceEnabled = (host: TestHost, instanceId: string) =>
  onHost(
    host,
    Effect.flatMap(ServerSettings.ServerSettingsService, (settings) => settings.getSettings),
  ).pipe(Effect.map((settings) => settings.providerInstances[instanceId as never]?.enabled));

const settingValue = (host: TestHost) =>
  onHost(
    host,
    Effect.flatMap(ServerSettings.ServerSettingsService, (settings) => settings.getSettings),
  );

const hostPhases = (operation: FleetOperation, hosts: ReadonlyArray<TestHost>) =>
  hosts.map((host) => operation.hosts[host.environmentId]?.phase);

it.effect("an owner-approved agent.enable lands on all three hosts", () =>
  Effect.gen(function* () {
    const { alpha, all } = yield* threeHosts();
    const owner = makeTestOwner();
    yield* pairAll(owner, all);
    const iat = yield* nowSeconds;
    const body = { driver: "cursor" };
    const approval = owner.sign(
      approvalPayload({ id: "op-enable", kind: "agent.enable", targets: all, body, iat }),
    );
    const started = yield* start(
      alpha,
      { kind: "agent.enable", driver: "cursor" } as never,
      approval,
    );
    const operation = yield* settled(alpha, started.id);
    assert.strictEqual(operation.phase, "succeeded");
    assert.deepStrictEqual(hostPhases(operation, all), ["succeeded", "succeeded", "succeeded"]);
    for (const host of all) assert.strictEqual(yield* instanceEnabled(host, "cursor"), true);
  }).pipe(Effect.scoped),
);

// Settings fold an `enabled` inside the config into the instance's own on read and write, so a
// stored off switch there cannot outlive agent.enable.
it.effect("agent.enable turns on an agent whose config was stored switched off", () =>
  Effect.gen(function* () {
    const { alpha, all } = yield* threeHosts();
    const owner = makeTestOwner();
    yield* pairAll(owner, all);
    const mistral = ProviderInstanceId.make("mistral");
    for (const host of all) {
      yield* onHost(
        host,
        Effect.flatMap(ServerSettings.ServerSettingsService, (settings) =>
          settings.updateProviderInstance(
            {
              operation: "upsert",
              instanceId: mistral,
              instance: {
                driver: ProviderDriverKind.make("mistral"),
                enabled: false,
                config: { enabled: false, allowance: "vibe" },
              },
            },
            {},
          ),
        ),
      );
    }
    const iat = yield* nowSeconds;
    const body = { driver: "mistral" };
    const approval = owner.sign(
      approvalPayload({ id: "op-enable-mistral", kind: "agent.enable", targets: all, body, iat }),
    );
    const operation = yield* settled(
      alpha,
      (yield* start(alpha, { kind: "agent.enable", driver: "mistral" } as never, approval)).id,
    );
    assert.deepStrictEqual(hostPhases(operation, all), ["succeeded", "succeeded", "succeeded"]);
    for (const host of all) {
      const instance = (yield* settingValue(host)).providerInstances[mistral]!;
      assert.strictEqual(resolveProviderInstanceEnabled(instance), true);
      assert.strictEqual((instance.config as { allowance?: string }).allowance, "vibe");
    }
  }).pipe(Effect.scoped),
);

// "Use by default" on a subscription's route line: every host's agent spends that route.
it.effect("route.setup makes a route the agent's default on all three hosts, and back", () =>
  Effect.gen(function* () {
    const { alpha, all } = yield* threeHosts();
    const owner = makeTestOwner();
    yield* pairAll(owner, all);
    const claude = ProviderInstanceId.make("claudeAgent");
    for (const host of all) {
      yield* onHost(
        host,
        Effect.flatMap(ServerSettings.ServerSettingsService, (settings) =>
          settings.updateProviderInstance(
            {
              operation: "upsert",
              instanceId: claude,
              instance: { driver: ProviderDriverKind.make("claudeAgent"), enabled: true },
            },
            {},
          ),
        ),
      );
    }
    const choose = Effect.fn(function* (id: string, routeId: string) {
      const iat = yield* nowSeconds;
      const body = { instanceId: claude, routeId, makeDefault: true };
      const approval = owner.sign(
        approvalPayload({ id, kind: "route.setup", targets: all, body, iat }),
      );
      return yield* settled(
        alpha,
        (yield* start(alpha, { kind: "route.setup", ...body } as never, approval)).id,
      );
    });
    const toApi = yield* choose("op-route-api", "included-api");
    assert.deepStrictEqual(hostPhases(toApi, all), ["succeeded", "succeeded", "succeeded"]);
    for (const host of all) {
      const instance = (yield* settingValue(host)).providerInstances[claude]!;
      assert.strictEqual(instance.defaultRouteId, "included-api");
      assert.strictEqual(instance.enabled, true);
    }
    const toPlan = yield* choose("op-route-plan", "plan");
    assert.deepStrictEqual(hostPhases(toPlan, all), ["succeeded", "succeeded", "succeeded"]);
    for (const host of all) {
      assert.isUndefined((yield* settingValue(host)).providerInstances[claude]!.defaultRouteId);
    }
  }).pipe(Effect.scoped),
);

it.effect("a settings change lands on every host and a per-host key is never fanned out", () =>
  Effect.gen(function* () {
    const { alpha, beta, gamma, all } = yield* threeHosts();
    const owner = makeTestOwner();
    yield* pairAll(owner, all);
    const iat = yield* nowSeconds;
    const fleetWide = owner.sign(
      approvalPayload({
        id: "op-settings",
        kind: "settings.change",
        targets: all,
        body: { patch: { keepAwakeWhileAgentsWork: false } },
        iat,
      }),
    );
    const operation = yield* settled(
      alpha,
      (yield* start(
        alpha,
        { kind: "settings.change", patch: { keepAwakeWhileAgentsWork: false } },
        fleetWide,
      )).id,
    );
    assert.strictEqual(operation.phase, "succeeded");
    for (const host of all) {
      assert.strictEqual((yield* settingValue(host)).keepAwakeWhileAgentsWork, false);
    }

    const perHostEverywhere = owner.sign(
      approvalPayload({
        id: "op-per-host-everywhere",
        kind: "settings.change",
        targets: all,
        body: { patch: { addProjectBaseDirectory: "/srv/projects" } },
        iat: iat + 1,
      }),
    );
    for (const host of all) {
      const answer = yield* deliver(host, perHostEverywhere);
      assert.strictEqual(answer.phase, "failed");
    }
    const perHostOnBeta = owner.sign(
      approvalPayload({
        id: "op-per-host-beta",
        kind: "settings.change",
        targets: [beta],
        body: { patch: { addProjectBaseDirectory: "/srv/projects" } },
        iat: iat + 2,
      }),
    );
    assert.strictEqual((yield* deliver(beta, perHostOnBeta)).phase, "succeeded");
    assert.strictEqual((yield* deliver(gamma, perHostOnBeta)).phase, "failed");
    assert.strictEqual((yield* settingValue(beta)).addProjectBaseDirectory, "/srv/projects");
    assert.notStrictEqual((yield* settingValue(alpha)).addProjectBaseDirectory, "/srv/projects");
    assert.notStrictEqual((yield* settingValue(gamma)).addProjectBaseDirectory, "/srv/projects");
  }).pipe(Effect.scoped),
);

it.effect(
  "a change the installation's policy owns becomes a change request and changes no host",
  () =>
    Effect.gen(function* () {
      const policy = {
        schemaVersion: 1 as const,
        organization: "Example",
        settings: {
          "providerInstances.cursor": { value: { driver: "cursor", enabled: false }, locked: true },
        },
      };
      const { alpha, all } = yield* threeHosts({
        alpha: { configOwnership: "declared", policy },
        beta: { configOwnership: "declared", policy },
        gamma: { configOwnership: "declared", policy },
      });
      const owner = makeTestOwner();
      yield* pairAll(owner, all);
      const iat = yield* nowSeconds;
      const approval = owner.sign(
        approvalPayload({
          id: "op-declared",
          kind: "agent.enable",
          targets: all,
          body: { driver: "cursor" },
          iat,
        }),
      );
      const operation = yield* start(
        alpha,
        { kind: "agent.enable", driver: "cursor" } as never,
        approval,
      );
      assert.strictEqual(operation.kind, "config.change-request");
      assert.strictEqual(operation.request.kind, "config.change-request");
      if (operation.request.kind === "config.change-request") {
        assert.strictEqual(operation.request.repair.kind, "agent.enable");
        assert.deepStrictEqual(operation.request.repair.actions, ["fix-with-agent"]);
      }
      for (const host of all) assert.notStrictEqual(yield* instanceEnabled(host, "cursor"), true);
    }).pipe(Effect.scoped),
);

it.effect("a host that is down during an operation leaves it partial", () =>
  Effect.gen(function* () {
    const { network, alpha, gamma, all } = yield* threeHosts();
    const owner = makeTestOwner();
    yield* pairAll(owner, all);
    network.setDown(gamma.environmentId, true);
    const iat = yield* nowSeconds;
    const approval = owner.sign(
      approvalPayload({
        id: "op-partial",
        kind: "agent.enable",
        targets: all,
        body: { driver: "cursor" },
        iat,
      }),
    );
    const operation = yield* settled(
      alpha,
      (yield* start(alpha, { kind: "agent.enable", driver: "cursor" } as never, approval)).id,
    );
    assert.strictEqual(operation.phase, "partial");
    assert.deepStrictEqual(hostPhases(operation, all), ["succeeded", "succeeded", "failed"]);
    assert.strictEqual(yield* instanceEnabled(gamma, "cursor"), undefined);

    network.setDown(gamma.environmentId, false);
    yield* start(alpha, { kind: "agent.enable", driver: "cursor" } as never, approval);
    const retried = yield* settled(alpha, operation.id);
    assert.strictEqual(retried.phase, "succeeded");
    assert.strictEqual(yield* instanceEnabled(gamma, "cursor"), true);
  }).pipe(Effect.scoped),
);

it.effect("beta refuses a change approved from a session without providers:manage there", () =>
  Effect.gen(function* () {
    const { alpha, beta, gamma, all } = yield* threeHosts();
    const owner = makeTestOwner();
    yield* owner.pair(alpha);
    yield* owner.pair(beta, [AuthOrchestrationReadScope, AuthSettingsWriteScope]);
    yield* owner.pair(gamma);
    const iat = yield* nowSeconds;
    const approval = owner.sign(
      approvalPayload({
        id: "op-scope",
        kind: "agent.enable",
        targets: all,
        body: { driver: "cursor" },
        iat,
      }),
    );
    const operation = yield* settled(
      alpha,
      (yield* start(alpha, { kind: "agent.enable", driver: "cursor" } as never, approval)).id,
    );
    const betaRow = operation.hosts[beta.environmentId];
    assert.strictEqual(betaRow?.phase, "needs-user");
    assert.strictEqual(betaRow?.reason, "insufficient-scope");
    assert.deepStrictEqual(hostPhases(operation, [alpha, gamma]), ["succeeded", "succeeded"]);
    assert.strictEqual(yield* instanceEnabled(beta, "cursor"), undefined);
  }).pipe(Effect.scoped),
);

it.effect("every recipient refuses a forged, altered or foreign approval", () =>
  Effect.gen(function* () {
    const { all } = yield* threeHosts();
    const owner = makeTestOwner();
    yield* pairAll(owner, all);
    const iat = yield* nowSeconds;
    const genuine = owner.sign(
      approvalPayload({
        id: "op-genuine",
        kind: "agent.enable",
        targets: all,
        body: { driver: "cursor" },
        iat,
      }),
    );
    const [header, , signature] = genuine.split(".");
    const altered = `${header}.${Buffer.from(
      JSON.stringify(
        approvalPayload({
          id: "op-genuine",
          kind: "agent.enable",
          targets: all,
          body: { driver: "codex" },
          iat,
        }),
      ),
    ).toString("base64url")}.${signature}`;
    const stranger = makeTestOwner().sign(
      approvalPayload({
        id: "op-stranger",
        kind: "agent.enable",
        targets: all,
        body: { driver: "cursor" },
        iat,
      }),
    );
    for (const host of all) {
      for (const approval of ["", "not.a.jws", altered, stranger]) {
        assert.notStrictEqual((yield* deliver(host, approval)).phase, "succeeded");
      }
      assert.strictEqual(yield* instanceEnabled(host, "codex"), undefined);
      assert.strictEqual(yield* instanceEnabled(host, "cursor"), undefined);
    }
  }).pipe(Effect.scoped),
);

/** A host as the owner's client reads it from that host, keys included. */
const member = (host: TestHost) => identityOf(host);

/** A `host.add` body that adds `added` to a fleet whose members are then `members`. */
const hostAdd = (added: ReadonlyArray<TestHost>, members: ReadonlyArray<TestHost>) => ({
  hosts: added.map(member),
  newHost: { members: members.map(member), grants: [] },
});

const memberIds = (host: TestHost) =>
  onHost(
    host,
    Effect.flatMap(FleetMembership.FleetMembership, (membership) => membership.members),
  ).pipe(Effect.map((members) => members.map((entry) => entry.environmentId).toSorted()));

it.effect("hosts enrol only through the owner's approval", () =>
  Effect.gen(function* () {
    const { alpha, beta, gamma, all } = yield* threeHosts();
    const owner = makeTestOwner();
    yield* pairAll(owner, all);
    const iat = yield* nowSeconds;
    const intruder = makeTestOwner();
    const mallory = {
      ...member(beta),
      environmentId: "host-mallory" as EnvironmentId,
      name: "mallory",
    };
    const unapproved = intruder.sign(
      approvalPayload({
        id: "op-mallory",
        kind: "host.add",
        targets: [alpha],
        body: { hosts: [mallory], newHost: { members: [member(alpha), mallory], grants: [] } },
        iat,
      }),
    );
    const refused = yield* deliver(alpha, unapproved);
    assert.strictEqual(refused.phase, "needs-user");
    assert.strictEqual(refused.reason, "unknown-approver");
    assert.deepStrictEqual(yield* memberIds(alpha), []);

    const addBeta = owner.sign(
      approvalPayload({
        id: "op-add-beta",
        kind: "host.add",
        targets: [alpha, beta],
        body: hostAdd([beta], [alpha, beta]),
        iat,
      }),
    );
    const first = yield* settled(alpha, (yield* start(alpha, { kind: "host.add" }, addBeta)).id);
    assert.strictEqual(first.phase, "succeeded");
    const addGamma = owner.sign(
      approvalPayload({
        id: "op-add-gamma",
        kind: "host.add",
        targets: [alpha, beta, gamma],
        body: hostAdd([gamma], [alpha, beta, gamma]),
        iat: iat + 1,
      }),
    );
    const second = yield* settled(alpha, (yield* start(alpha, { kind: "host.add" }, addGamma)).id);
    assert.strictEqual(second.phase, "succeeded");
    const everyone = all.map((host) => host.environmentId).toSorted();
    for (const host of all) assert.deepStrictEqual(yield* memberIds(host), everyone);
    assert.isFalse((yield* memberIds(alpha)).includes(mallory.environmentId));
  }).pipe(Effect.scoped),
);

it.effect("three hosts that pin nobody form a fleet from one statement any of them carries", () =>
  Effect.gen(function* () {
    const { alpha, beta, all } = yield* threeHosts();
    const owner = makeTestOwner();
    yield* pairAll(owner, all);
    const iat = yield* nowSeconds;
    const formation = owner.sign(
      approvalPayload({
        id: "op-form",
        kind: "host.add",
        targets: all,
        body: hostAdd(all, all),
        iat,
      }),
    );
    const formed = yield* settled(beta, (yield* start(beta, { kind: "host.add" }, formation)).id);
    assert.strictEqual(formed.phase, "succeeded");
    const everyone = all.map((host) => host.environmentId).toSorted();
    for (const host of all) assert.deepStrictEqual(yield* memberIds(host), everyone);
    const tampered = owner.sign(
      approvalPayload({
        id: "op-form-swapped",
        kind: "host.add",
        targets: all,
        body: {
          ...hostAdd(all, all),
          hosts: [{ ...member(beta), signing: member(alpha).signing }],
        },
        iat,
      }),
    );
    const [header, , signature] = tampered.split(".");
    const forged = `${header}.${Buffer.from(
      JSON.stringify(
        approvalPayload({
          id: "op-form",
          kind: "host.add",
          targets: all,
          body: hostAdd(all, all),
          iat,
        }),
      ),
    ).toString("base64url")}.${signature}`;
    for (const host of all)
      assert.notStrictEqual((yield* deliver(host, forged)).phase, "succeeded");
  }).pipe(Effect.scoped),
);

it.effect("a late older enable does not undo a newer disable on any host", () =>
  Effect.gen(function* () {
    const { all } = yield* threeHosts();
    const owner = makeTestOwner();
    yield* pairAll(owner, all);
    const iat = yield* nowSeconds;
    const enable = owner.sign(
      approvalPayload({
        id: "op-enable-old",
        kind: "agent.enable",
        targets: all,
        body: { driver: "cursor" },
        iat,
      }),
    );
    const disable = owner.sign(
      approvalPayload({
        id: "op-disable-new",
        kind: "agent.disable",
        targets: all,
        body: { instanceId: "cursor" },
        iat: iat + 5,
      }),
    );
    for (const host of all) {
      assert.strictEqual((yield* deliver(host, disable)).phase, "succeeded");
      const late = yield* deliver(host, enable);
      assert.strictEqual(late.phase, "skipped");
      assert.strictEqual(late.reason, "superseded");
      assert.strictEqual(yield* instanceEnabled(host, "cursor"), false);
      assert.deepStrictEqual(yield* deliver(host, disable), { phase: "succeeded" });
    }
  }).pipe(Effect.scoped),
);

it.effect("an expired approval is refused and approving again from a live session works", () =>
  Effect.gen(function* () {
    const { alpha } = yield* threeHosts();
    const owner = makeTestOwner();
    const session = yield* owner.pair(alpha);
    const iat = yield* nowSeconds;
    const tooLong = owner.sign(
      approvalPayload({
        id: "op-too-long",
        kind: "agent.enable",
        targets: [alpha],
        body: { driver: "cursor" },
        iat,
        lifetimeSeconds: 8 * 24 * 60 * 60,
      }),
    );
    assert.strictEqual((yield* deliver(alpha, tooLong)).reason, "expired");
    const unbounded = owner.sign(
      approvalPayload({
        id: "op-unbounded",
        kind: "agent.enable",
        targets: [alpha],
        body: { driver: "cursor" },
        iat,
        lifetimeSeconds: null,
      }),
    );
    assert.strictEqual((yield* deliver(alpha, unbounded)).reason, "expired");
    alpha.sessions.delete(session);
    const afterRevoke = owner.sign(
      approvalPayload({
        id: "op-revoked",
        kind: "agent.enable",
        targets: [alpha],
        body: { driver: "cursor" },
        iat,
      }),
    );
    assert.strictEqual((yield* deliver(alpha, afterRevoke)).reason, "unknown-approver");
    yield* owner.pair(alpha);
    assert.strictEqual((yield* deliver(alpha, afterRevoke)).phase, "succeeded");
  }).pipe(Effect.scoped),
);

/** The owner adds the second and third host to the first one's fleet. */
const enrol = (owner: TestOwner, hosts: readonly [TestHost, TestHost, TestHost], iat: number) =>
  Effect.gen(function* () {
    const [alpha, beta, gamma] = hosts;
    for (const [index, added] of [beta, gamma].entries()) {
      const targets = index === 0 ? [alpha, beta] : [alpha, beta, gamma];
      const approval = owner.sign(
        approvalPayload({
          id: `op-enrol-${added.name}`,
          kind: "host.add",
          targets,
          body: hostAdd([added], targets),
          iat: iat + index,
        }),
      );
      const started = yield* start(alpha, { kind: "host.add" }, approval);
      yield* settled(alpha, started.id);
    }
  });

const propose = (coordinator: TestHost, payload: FleetApprovalPayload) =>
  onHost(
    coordinator,
    Effect.flatMap(FleetOperations.FleetOperations, (operations) =>
      operations.propose({ payload, summary: "Enable Cursor on every host." }),
    ),
  );

it.effect(
  "with deploy ask an agent's change waits for the owner; with automatic it applies at once",
  () =>
    Effect.gen(function* () {
      const ask = { push: "pull-request" as const, deploy: "ask" as const };
      const asking = yield* threeHosts({
        alpha: { changePolicy: ask },
        beta: { changePolicy: ask },
        gamma: { changePolicy: ask },
      });
      const owner = makeTestOwner();
      yield* pairAll(owner, asking.all);
      const iat = yield* nowSeconds;
      const proposal = approvalPayload({
        id: "op-proposed",
        kind: "agent.enable",
        targets: asking.all,
        body: { driver: "cursor" },
        iat,
      });
      const waiting = yield* propose(asking.alpha, proposal);
      assert.deepStrictEqual(hostPhases(waiting, asking.all), [
        "needs-user",
        "needs-user",
        "needs-user",
      ]);
      for (const host of asking.all)
        assert.strictEqual(yield* instanceEnabled(host, "cursor"), undefined);
      const approved = yield* onHost(
        asking.alpha,
        Effect.flatMap(FleetOperations.FleetOperations, (operations) =>
          operations.respond({
            operationId: waiting.id,
            environmentId: asking.alpha.environmentId,
            interactionId: "approve",
            response: { type: "approval", approved: true },
            proof: { approval: owner.sign(proposal) },
          }),
        ),
      );
      const done = yield* settled(asking.alpha, approved.id);
      assert.strictEqual(done.phase, "succeeded");
      for (const host of asking.all)
        assert.strictEqual(yield* instanceEnabled(host, "cursor"), true);

      const automatic = yield* threeHosts();
      yield* pairAll(owner, automatic.all);
      yield* enrol(owner, automatic.all, iat);
      const applied = yield* settled(
        automatic.alpha,
        (yield* propose(automatic.alpha, {
          ...proposal,
          id: "op-automatic",
          targets: automatic.all.map((host) => host.environmentId),
        })).id,
      );
      assert.strictEqual(applied.phase, "succeeded");
      for (const host of automatic.all)
        assert.strictEqual(yield* instanceEnabled(host, "cursor"), true);
    }).pipe(Effect.scoped),
);

it.effect("changing the change policy always needs the owner's approval", () =>
  Effect.gen(function* () {
    const { alpha, beta, all } = yield* threeHosts();
    const owner = makeTestOwner();
    yield* pairAll(owner, all);
    yield* enrol(owner, all, 0);
    const iat = yield* nowSeconds;
    const loosened = { push: "merge" as const, deploy: "automatic" as const };
    const policyChange = approvalPayload({
      id: "op-policy",
      kind: "policy.change",
      targets: all,
      body: { policy: loosened },
      iat: iat + 10,
    });
    const proposedHere = yield* onHost(
      beta,
      Effect.flatMap(FleetDelivery.FleetDelivery, (delivery) =>
        delivery.deliver({ _tag: "proposal", payload: policyChange, from: alpha.environmentId }),
      ),
    );
    assert.strictEqual(proposedHere.phase, "needs-user");
    const proposed = yield* propose(alpha, policyChange);
    assert.deepStrictEqual(hostPhases(proposed, all), ["needs-user", "needs-user", "needs-user"]);
    const effective = (host: TestHost) =>
      onHost(
        host,
        Effect.flatMap(FleetChangePolicyStore.FleetChangePolicyStore, (store) => store.effective),
      );
    for (const host of all) {
      assert.deepStrictEqual(yield* effective(host), { push: "pull-request", deploy: "automatic" });
    }
    const approved = yield* onHost(
      alpha,
      Effect.flatMap(FleetOperations.FleetOperations, (operations) =>
        operations.respond({
          operationId: proposed.id,
          environmentId: alpha.environmentId,
          interactionId: "approve",
          response: { type: "approval", approved: true },
          proof: { approval: owner.sign(policyChange) },
        }),
      ),
    );
    assert.strictEqual((yield* settled(alpha, approved.id)).phase, "succeeded");
    for (const host of all) assert.deepStrictEqual(yield* effective(host), loosened);
  }).pipe(Effect.scoped),
);

it.effect("each host publishes its own record without account addresses", () =>
  Effect.gen(function* () {
    const provider = {
      instanceId: "codex",
      driver: "codex",
      enabled: true,
      installed: true,
      version: "1.2.3",
      status: "ready",
      auth: { status: "authenticated", label: "owner@example.test" },
      checkedAt: "2026-12-03T00:00:00.000Z",
      models: [],
      slashCommands: [],
      skills: [],
    } as never;
    const { alpha, beta, all } = yield* threeHosts({
      alpha: { providers: [provider] },
      beta: { providers: [provider] },
      gamma: { providers: [provider] },
    });
    for (const host of all) {
      const record = yield* onHost(
        host,
        Effect.flatMap(FleetHostRecords.FleetHostRecords, (records) => records.own),
      );
      assert.strictEqual(record.environmentId, host.environmentId);
      assert.strictEqual(record.providers[0]?.auth.status, "authenticated");
      assert.isUndefined(record.providers[0]?.auth.account);
      assert.notInclude(JSON.stringify(record), "@example.test");
    }
    const remote = yield* onHost(
      alpha,
      Effect.flatMap(FleetHostRecords.FleetHostRecords, (records) =>
        records.read(beta.environmentId),
      ),
    );
    assert.strictEqual(remote.name, "beta");
  }).pipe(Effect.scoped),
);

/** The owner client's fleet calls, each answered by the addressed host in that client's session. */
const clientRpc = (
  hosts: ReadonlyArray<TestHost>,
  sessions: ReadonlyMap<EnvironmentId, string>,
) => {
  const host = (environmentId: EnvironmentId) =>
    hosts.find((candidate) => candidate.environmentId === environmentId)!;
  const rpc: FleetJoinRpc = {
    members: (environmentId) =>
      onHost(
        host(environmentId),
        Effect.flatMap(FleetMembership.FleetMembership, (membership) => membership.members),
      ).pipe(Effect.map((members) => ({ members: members.map(FleetMembership.publicMember) }))),
    hostRecord: (environmentId, input) =>
      onHost(
        host(environmentId),
        Effect.flatMap(FleetHostRecords.FleetHostRecords, (records) =>
          records.read(input.environmentId),
        ),
      ),
    startOperation: (environmentId, input) =>
      onHost(
        host(environmentId),
        Effect.flatMap(FleetOperations.FleetOperations, (operations) => operations.start(input)),
      ),
    registerApprovalKey: (environmentId, input) =>
      onHost(
        host(environmentId),
        Effect.flatMap(FleetApprovalKeys.FleetApprovalKeys, (keys) =>
          keys.register(input, sessions.get(environmentId) as never),
        ),
      ),
  };
  return rpc;
};

/** The owner's device key, signing as the apps do. */
const approverOf = (owner: TestOwner): FleetApprover => ({
  jwk: owner.jwk,
  sign: (statement) => Effect.succeed(owner.sign(statement as FleetApprovalPayload)),
});

it.effect("one client attach makes three hosts members of one another, with no user step", () =>
  Effect.gen(function* () {
    const { alpha, all } = yield* threeHosts({
      alpha: { transport: "http" },
      beta: { transport: "http" },
      gamma: { transport: "http" },
    });
    const owner = makeTestOwner();
    const sessions = new Map<EnvironmentId, string>();
    for (const host of all) sessions.set(host.environmentId, yield* owner.pair(host));
    for (const host of all) assert.deepStrictEqual(yield* memberIds(host), []);

    const join = joinAttachedHosts({
      rpc: clientRpc(all, sessions),
      hosts: all.map((host) => ({
        environmentId: host.environmentId,
        origin: member(host).origin,
      })),
      approver: approverOf(owner),
    });
    const started = yield* join;
    assert.isDefined(started);
    const joined = yield* settled(alpha, started!.id);
    assert.strictEqual(joined.phase, "succeeded");
    const everyone = all.map((host) => host.environmentId).toSorted();
    for (const host of all) assert.deepStrictEqual(yield* memberIds(host), everyone);

    // Attaching again changes nothing; the hosts now act together over their fleet links.
    assert.isUndefined(yield* join);
    const iat = yield* nowSeconds;
    const enable = owner.sign(
      approvalPayload({
        id: "op-after-join",
        kind: "agent.enable",
        targets: all,
        body: { driver: "cursor" },
        iat,
      }),
    );
    const operation = yield* settled(
      alpha,
      (yield* start(alpha, { kind: "agent.enable", driver: "cursor" } as never, enable)).id,
    );
    assert.deepStrictEqual(hostPhases(operation, all), ["succeeded", "succeeded", "succeeded"]);
  }).pipe(Effect.scoped),
);

it.effect("a host down while a client vouches for a new one stays a member of the others", () =>
  Effect.gen(function* () {
    const { network, alpha, beta, gamma, all } = yield* threeHosts();
    const delta = yield* makeTestHost(network, { name: "delta" });
    const owner = makeTestOwner();
    const sessions = new Map<EnvironmentId, string>();
    for (const host of [...all, delta]) sessions.set(host.environmentId, yield* owner.pair(host));
    const attached = (hosts: ReadonlyArray<TestHost>) =>
      hosts.map((host) => ({ environmentId: host.environmentId, origin: member(host).origin }));
    const approver = approverOf(owner);
    const first = yield* joinAttachedHosts({
      rpc: clientRpc(all, sessions),
      hosts: attached(all),
      approver,
    });
    assert.strictEqual((yield* settled(alpha, first!.id)).phase, "succeeded");

    // Gamma is down when the client next attaches, now also to delta; nobody forgets gamma.
    network.setDown(gamma.environmentId, true);
    const reachable = [alpha, beta, delta];
    const second = yield* joinAttachedHosts({
      rpc: clientRpc(reachable, sessions),
      hosts: attached(reachable),
      approver,
    });
    assert.strictEqual((yield* settled(alpha, second!.id)).phase, "succeeded");
    const ids = (hosts: ReadonlyArray<TestHost>) =>
      hosts.map((host) => host.environmentId).toSorted();
    for (const host of [alpha, beta])
      assert.deepStrictEqual(yield* memberIds(host), ids([...all, delta]));
    assert.deepStrictEqual(yield* memberIds(delta), ids(reachable));
  }).pipe(Effect.scoped),
);
