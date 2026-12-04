import { assert, it } from "@effect/vitest";
import { fleetSignInPlan, fleetViewModel, makeOwnerApprove } from "@t3tools/client-runtime/fleet";
import {
  ProviderDriverKind,
  ProviderInstanceId,
  type FleetApprovalKeyRegisterInput,
  type FleetMember,
  type ProviderAuthMethod,
  type ServerProvider,
} from "@t3tools/contracts";
import { CURSOR_BROWSER_METHOD_ID } from "@t3tools/provider-cursor/server";
import { VIBE_DELEGATED_AUTH_METHOD } from "@t3tools/provider-mistral/server";
import { CODEX_DEVICE_CODE_METHOD_ID } from "@t3tools/shared/subscriptionAccounts";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Stream from "effect/Stream";

import { CLAUDE_SETUP_TOKEN_METHOD_ID } from "../provider/ClaudeSetupToken.ts";
import {
  approvalPayload,
  identityOf,
  makeTestHost,
  makeTestOwner,
  onHost,
  type TestHost,
  type TestOwner,
} from "./fleet.testkit.ts";
import type { FleetApprovalPayload } from "./fleetApproval.ts";
import { credentialFingerprint } from "./fleetCrypto.ts";
import * as FleetCredentials from "./FleetCredentials.ts";
import * as FleetHostRecords from "./FleetHostRecords.ts";
import * as FleetOperations from "./FleetOperations.ts";
import { InProcessFleetNetwork } from "./FleetTransport.ts";

/**
 * The phone's one sign-in, end to end: the coordinator's record says how its agent's sign-in is
 * shared and which credential it holds; the client's plan and owner approval turn that into one
 * credential.propagate; every other host takes the credential.
 */

interface Agent {
  readonly name: string;
  readonly driver: string;
  readonly method: ProviderAuthMethod;
  readonly secret: string;
}

const method = (id: string, credentialScope: ProviderAuthMethod["credentialScope"]) =>
  ({
    id,
    name: id,
    description: null,
    type: "agent",
    remoteCapable: true,
    preferred: true,
    credentialScope,
  }) satisfies ProviderAuthMethod;

const AGENTS: ReadonlyArray<Agent> = [
  {
    name: "Claude",
    driver: "claudeAgent",
    method: method(CLAUDE_SETUP_TOKEN_METHOD_ID, "fleet-replicable"),
    secret: "sk-ant-oat01-fleet-e2e",
  },
  {
    name: "Grok Build",
    driver: "cursor",
    method: method(CURSOR_BROWSER_METHOD_ID, "fleet-replicable"),
    secret: '{"apiKey":"crsr-fleet-e2e"}',
  },
  {
    name: "Mistral Vibe",
    driver: "mistral",
    method: method(VIBE_DELEGATED_AUTH_METHOD, "fleet-replicable"),
    secret: "mistral-vibe-fleet-e2e",
  },
  {
    name: "Codex",
    driver: "codex",
    method: method(CODEX_DEVICE_CODE_METHOD_ID, "fleet-brokered"),
    secret: "",
  },
];

const SHARED_METHODS = new Set(AGENTS.map((agent) => agent.method.id));

/** A provider's own credential store on one host, as the provider streams supply it. */
const providerStore = () => {
  const secrets = new Map<string, string>();
  const bindings: Array<string> = [];
  const service: FleetCredentials.FleetCredentialMethods["Service"] = {
    handles: (grant) =>
      Effect.succeed(grant.mode === "fleet-brokered" || SHARED_METHODS.has(grant.methodId)),
    read: (grant) =>
      Effect.succeed(Option.map(Option.fromNullishOr(secrets.get(grant.methodId)), Redacted.make)),
    install: (grant, secret) =>
      Effect.sync(() => {
        secrets.set(grant.methodId, Redacted.value(secret));
        return "installed" as const;
      }),
    bindBrokered: (grant) =>
      Effect.sync(() => {
        bindings.push(`${grant.credentialId}@${grant.custodian}`);
        return "installed" as const;
      }),
  };
  return { secrets, bindings, service };
};

const provider = (agent: Agent, signedIn: boolean) =>
  ({
    instanceId: ProviderInstanceId.make(agent.driver),
    driver: ProviderDriverKind.make(agent.driver),
    enabled: true,
    installed: true,
    version: "1.0.0",
    status: "ready",
    auth: { status: signedIn ? "authenticated" : "unauthenticated" },
    checkedAt: "2026-12-04T00:00:00.000Z",
    models: [],
    slashCommands: [],
    skills: [],
  }) as unknown as ServerProvider;

const nowSeconds = Clock.currentTimeMillis.pipe(Effect.map((ms) => Math.floor(ms / 1_000)));

/** Alpha coordinates and holds the sign-in; beta and gamma run the agent signed out. */
const fleetFor = (agent: Agent) =>
  Effect.gen(function* () {
    const network = new InProcessFleetNetwork();
    const stores = [providerStore(), providerStore(), providerStore()] as const;
    const hosts: Array<TestHost> = [];
    for (const [index, name] of ["alpha", "beta", "gamma"].entries()) {
      hosts.push(
        yield* makeTestHost(network, {
          name,
          transport: "http",
          providers: [provider(agent, index === 0)],
          credentialMethods: stores[index]!.service,
          ...(index === 0
            ? {
                custodian: {
                  issue: () => Effect.succeed({ token: Redacted.make("token") }),
                  revoke: () => Effect.void,
                },
              }
            : {}),
        }),
      );
    }
    const owner = makeTestOwner();
    for (const host of hosts) yield* owner.pair(host);
    const [alpha] = hosts as [TestHost, TestHost, TestHost];
    const approval = owner.sign(
      approvalPayload({
        id: "op-form",
        kind: "host.add",
        targets: hosts,
        body: {
          hosts: hosts.map(identityOf),
          newHost: { members: hosts.map(identityOf), grants: [] },
        },
        iat: yield* nowSeconds,
        lifetimeSeconds: null,
      }),
    );
    const formed = yield* onHost(
      alpha,
      Effect.flatMap(FleetOperations.FleetOperations, (operations) =>
        operations.start({ request: { kind: "host.add" }, proof: { approval } }),
      ),
    );
    yield* settled(alpha, formed.id);
    if (agent.secret !== "") stores[0].secrets.set(agent.method.id, agent.secret);
    return { owner, hosts, stores };
  });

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

/** The phone: it reads the fleet from the coordinator, plans, approves and starts. */
const phoneSignIn = (owner: TestOwner, hosts: ReadonlyArray<TestHost>, agent: Agent) =>
  Effect.gen(function* () {
    const coordinator = hosts[0]!;
    const members: ReadonlyArray<FleetMember> = hosts.map((host) => {
      const { environmentId, name, origin } = identityOf(host);
      return { environmentId, name, origin };
    });
    const readRecord = (environmentId: FleetMember["environmentId"] | undefined) =>
      onHost(
        coordinator,
        Effect.flatMap(FleetHostRecords.FleetHostRecords, (records) => records.read(environmentId)),
      );
    const records = yield* Effect.forEach(members, (member) => readRecord(member.environmentId));
    const instanceId = ProviderInstanceId.make(agent.driver);
    const plan = fleetSignInPlan({
      coordinator: coordinator.environmentId,
      instanceId,
      methods: [agent.method],
      hosts: fleetViewModel(members, records).agents.find((entry) => entry.driver === agent.driver)!
        .hosts,
    });
    assert.strictEqual(plan.kind, "shared");
    if (plan.kind !== "shared") throw new Error("expected a shared plan");
    const approve = makeOwnerApprove({
      rpc: {
        members: () => Effect.succeed({ members }),
        hostRecord: (_environmentId, input) => readRecord(input.environmentId),
        registerApprovalKey: () => Effect.succeed({ keyId: "phone" }),
      },
      approver: Effect.succeed({
        jwk: owner.jwk as unknown as FleetApprovalKeyRegisterInput["jwk"],
        sign: (statement) =>
          Effect.sync(() => owner.sign(statement as unknown as FleetApprovalPayload)),
      }),
      coordinator: () => coordinator.environmentId,
    });
    const proof = yield* approve(plan.request, plan.targets);
    const started = yield* onHost(
      coordinator,
      Effect.flatMap(FleetOperations.FleetOperations, (operations) =>
        operations.start({ request: plan.request, proof, hosts: plan.targets }),
      ),
    );
    return { plan, records, operation: yield* settled(coordinator, started.id) };
  });

for (const agent of AGENTS) {
  it.effect(`one phone sign-in reaches every host: ${agent.name}`, () =>
    Effect.gen(function* () {
      const { owner, hosts, stores } = yield* fleetFor(agent);
      const { plan, records, operation } = yield* phoneSignIn(owner, hosts, agent);

      // The coordinator's record says how the sign-in is shared, never the secret itself.
      const own = records[0]!.providers.find((entry) => entry.driver === agent.driver)!;
      assert.strictEqual(own.auth.scope, agent.method.credentialScope);
      if (agent.secret !== "") {
        assert.strictEqual(
          own.auth.keyFingerprint,
          credentialFingerprint(agent.method.id, agent.secret),
        );
        assert.notInclude(JSON.stringify(records), agent.secret);
      }

      assert.deepStrictEqual(
        plan.targets,
        hosts.map((host) => host.environmentId),
      );
      assert.deepStrictEqual(
        hosts.map((host) => operation.hosts[host.environmentId]?.phase),
        ["succeeded", "succeeded", "succeeded"],
      );
      if (agent.secret !== "") {
        assert.strictEqual(stores[1].secrets.get(agent.method.id), agent.secret);
        assert.strictEqual(stores[2].secrets.get(agent.method.id), agent.secret);
      } else {
        for (const store of [stores[1], stores[2]]) {
          assert.deepStrictEqual(
            store.bindings.map((binding) => binding.split("@")[1]),
            [hosts[0]!.environmentId],
          );
        }
      }
    }).pipe(Effect.scoped),
  );
}

it.effect("a host that holds no shared credential publishes no fingerprint", () =>
  Effect.gen(function* () {
    const agent = { ...AGENTS[0]!, secret: "" };
    const { hosts } = yield* fleetFor(agent);
    const record = yield* onHost(
      hosts[0]!,
      Effect.flatMap(FleetHostRecords.FleetHostRecords, (records) => records.own),
    );
    const own = record.providers.find((entry) => entry.driver === agent.driver)!;
    assert.isUndefined(own.auth.keyFingerprint);
    assert.isUndefined(own.auth.scope);
  }).pipe(Effect.scoped),
);
