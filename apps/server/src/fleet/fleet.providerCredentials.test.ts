import { assert, it } from "@effect/vitest";
import { EnvironmentId, ProviderInstanceId, type FleetOperation } from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Stream from "effect/Stream";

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
import { credentialFingerprint } from "./fleetCrypto.ts";
import * as FleetCredentials from "./FleetCredentials.ts";
import * as FleetOperations from "./FleetOperations.ts";
import { InProcessFleetNetwork } from "./FleetTransport.ts";

const CLAUDE = ProviderInstanceId.make("claudeAgent");
const CODEX = ProviderInstanceId.make("codex");
const SETUP_TOKEN_METHOD = "claude-setup-token";
const SETUP_TOKEN = "sk-ant-oat01-fleet-test-token";

const nowSeconds = Clock.currentTimeMillis.pipe(Effect.map((ms) => Math.floor(ms / 1_000)));

/** A provider's own store, as a provider stream would supply it: one map per host. */
const providerStore = (locked = false) => {
  const secrets = new Map<string, string>();
  const bindings: Array<string> = [];
  const service: FleetCredentials.FleetCredentialMethods["Service"] = {
    handles: (grant) =>
      Effect.succeed(grant.methodId === SETUP_TOKEN_METHOD || grant.mode === "fleet-brokered"),
    read: (grant) =>
      Effect.succeed(Option.map(Option.fromNullishOr(secrets.get(grant.methodId)), Redacted.make)),
    install: (grant, secret) =>
      Effect.sync(() => {
        if (locked) return "locked" as const;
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

const settledOn = (host: TestHost, operationId: string) =>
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

const signAndRun = (
  owner: TestOwner,
  coordinator: TestHost,
  input: { readonly id: string; readonly kind: string; readonly targets: ReadonlyArray<TestHost> },
  body: FleetApprovalPayload["body"],
) =>
  Effect.gen(function* () {
    const approval = owner.sign(
      approvalPayload({ ...input, body, iat: yield* nowSeconds, lifetimeSeconds: null }),
    );
    const started = yield* onHost(
      coordinator,
      Effect.flatMap(FleetOperations.FleetOperations, (operations) =>
        operations.start({ request: { kind: input.kind } as never, proof: { approval } }),
      ),
    );
    return yield* settledOn(coordinator, started.id);
  });

const phases = (operation: FleetOperation, hosts: ReadonlyArray<TestHost>) =>
  hosts.map((host) => operation.hosts[host.environmentId]?.phase);

/** Three hosts over the fleet API, each with its own provider store and options. */
const fleetOver = (options: Record<string, Partial<TestHostOptions>>) =>
  Effect.gen(function* () {
    const network = new InProcessFleetNetwork();
    const hosts: Array<TestHost> = [];
    for (const name of ["alpha", "beta", "gamma"]) {
      hosts.push(yield* makeTestHost(network, { name, transport: "http", ...options[name] }));
    }
    const owner = makeTestOwner();
    for (const host of hosts) yield* owner.pair(host);
    const formed = yield* signAndRun(
      owner,
      hosts[0]!,
      { id: "op-form", kind: "host.add", targets: hosts },
      { hosts: hosts.map(identityOf), newHost: { members: hosts.map(identityOf), grants: [] } },
    );
    assert.strictEqual(formed.phase, "succeeded");
    const [alpha, beta, gamma] = hosts as [TestHost, TestHost, TestHost];
    return { owner, alpha, beta, gamma, all: hosts };
  });

it.effect("a setup token held in the provider's own store reaches every host's store", () =>
  Effect.gen(function* () {
    const stores = { alpha: providerStore(), beta: providerStore(), gamma: providerStore(true) };
    const { owner, alpha, beta, gamma, all } = yield* fleetOver({
      alpha: { credentialMethods: stores.alpha.service },
      beta: { credentialMethods: stores.beta.service },
      gamma: { credentialMethods: stores.gamma.service },
    });
    stores.alpha.secrets.set(SETUP_TOKEN_METHOD, SETUP_TOKEN);
    const operation = yield* signAndRun(
      owner,
      alpha,
      { id: "op-claude", kind: "credential.propagate", targets: all },
      {
        credentialId: "claude-subscription",
        instanceId: CLAUDE,
        methodId: SETUP_TOKEN_METHOD,
        mode: "fleet-replicable",
        fingerprint: credentialFingerprint(SETUP_TOKEN_METHOD, SETUP_TOKEN),
      },
    );
    assert.deepStrictEqual(phases(operation, [alpha, beta]), ["succeeded", "succeeded"]);
    assert.strictEqual(stores.beta.secrets.get(SETUP_TOKEN_METHOD), SETUP_TOKEN);
    // A host whose policy manages the provider's sign-in says so instead of installing.
    assert.strictEqual(operation.hosts[gamma.environmentId]?.reason, "credential-locked-by-policy");
    assert.isFalse(stores.gamma.secrets.has(SETUP_TOKEN_METHOD));
  }).pipe(Effect.scoped),
);

it.effect("members get Codex tokens only from their grant's custodian, sealed, while they hold it", () =>
  Effect.gen(function* () {
    const issued: Array<string> = [];
    const custodian: FleetCredentials.FleetBrokerCustodian["Service"] = {
      issue: ({ requester }) =>
        Effect.sync(() => {
          issued.push(requester);
          return { token: Redacted.make(`access-token-for-${requester}`) };
        }),
      revoke: () => Effect.void,
    };
    const stores = { beta: providerStore(), gamma: providerStore() };
    const { owner, alpha, beta, gamma, all } = yield* fleetOver({
      alpha: { custodian },
      beta: { credentialMethods: stores.beta.service },
      gamma: { credentialMethods: stores.gamma.service },
    });
    const granted = yield* signAndRun(
      owner,
      alpha,
      { id: "op-codex", kind: "credential.propagate", targets: all },
      {
        credentialId: "codex-chatgpt",
        instanceId: CODEX,
        methodId: "chatgpt-device-code",
        mode: "fleet-brokered",
        custodian: alpha.environmentId,
        chatgptAccountId: "account-1",
      },
    );
    assert.deepStrictEqual(phases(granted, all), ["succeeded", "succeeded", "succeeded"]);
    assert.deepStrictEqual(stores.beta.bindings, [`codex-chatgpt@${alpha.environmentId}`]);

    const fetch = (host: TestHost) =>
      onHost(
        host,
        Effect.flatMap(FleetCredentials.FleetCredentials, (credentials) =>
          credentials.fetchBrokered("codex-chatgpt"),
        ),
      );
    const token = yield* fetch(beta);
    assert.strictEqual(Redacted.value(token.token), `access-token-for-${beta.environmentId}`);

    yield* signAndRun(
      owner,
      alpha,
      { id: "op-remove-gamma", kind: "host.remove", targets: all },
      { environmentId: gamma.environmentId },
    );
    const refused = yield* Effect.flip(fetch(gamma));
    assert.notInclude(String(refused), "access-token");
    assert.deepStrictEqual(issued, [EnvironmentId.make(beta.environmentId)]);
  }).pipe(Effect.scoped),
);
