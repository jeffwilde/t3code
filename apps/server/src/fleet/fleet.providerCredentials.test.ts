import { assert, it } from "@effect/vitest";
import { EnvironmentId, ProviderInstanceId, type FleetOperation } from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Context from "effect/Context";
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
import { credentialFingerprint, sealForHost } from "./fleetCrypto.ts";
import * as FleetCredentials from "./FleetCredentials.ts";
import * as FleetHostKeys from "./FleetHostKeys.ts";
import * as FleetHostRecords from "./FleetHostRecords.ts";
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
    return { network, owner, alpha, beta, gamma, all: hosts };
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

it.effect(
  "members get Codex tokens only from their grant's custodian, sealed, while they hold it",
  () =>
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

const KEY_0 = "grok-key-0";
const KEY_1 = "grok-key-1";
const KEY_2 = "grok-key-2";
const fingerprintOf = (key: string) => credentialFingerprint(SETUP_TOKEN_METHOD, key);

const renewableGrant = (renewer: TestHost) => ({
  credentialId: "grok-build",
  instanceId: CLAUDE,
  methodId: SETUP_TOKEN_METHOD,
  mode: "fleet-replicable" as const,
  fingerprint: fingerprintOf(KEY_0),
  renewer: renewer.environmentId,
});

/** A fleet sharing KEY_0 under a grant whose renewer is alpha, the sign-in host. */
const renewableFleet = Effect.gen(function* () {
  const stores = { alpha: providerStore(), beta: providerStore(), gamma: providerStore() };
  const fleet = yield* fleetOver({
    alpha: { credentialMethods: stores.alpha.service },
    beta: { credentialMethods: stores.beta.service },
    gamma: { credentialMethods: stores.gamma.service },
  });
  stores.alpha.secrets.set(SETUP_TOKEN_METHOD, KEY_0);
  const shared = yield* signAndRun(
    fleet.owner,
    fleet.alpha,
    { id: "op-grok", kind: "credential.propagate", targets: fleet.all },
    renewableGrant(fleet.alpha),
  );
  assert.deepStrictEqual(phases(shared, fleet.all), ["succeeded", "succeeded", "succeeded"]);
  return { ...fleet, stores };
});

/** The renewer's provider renewed its key; the fleet core is told, as W5's renewal hook does. */
const renew = (host: TestHost, store: ReturnType<typeof providerStore>, from: string, to: string) =>
  Effect.gen(function* () {
    store.secrets.set(SETUP_TOKEN_METHOD, to);
    yield* onHost(
      host,
      Effect.flatMap(FleetCredentials.FleetCredentials, (credentials) =>
        credentials.renewed({
          instanceId: CLAUDE,
          methodId: SETUP_TOKEN_METHOD,
          predecessorFingerprint: fingerprintOf(from),
        }),
      ),
    );
  });

it.effect("holders take the renewer's renewed key in place of the approved one", () =>
  Effect.gen(function* () {
    const { alpha, stores } = yield* renewableFleet;
    yield* renew(alpha, stores.alpha, KEY_0, KEY_1);
    assert.strictEqual(stores.beta.secrets.get(SETUP_TOKEN_METHOD), KEY_1);
    assert.strictEqual(stores.gamma.secrets.get(SETUP_TOKEN_METHOD), KEY_1);
  }).pipe(Effect.scoped),
);

it.effect("a host that missed renewals, or joined after them, catches up from the renewer", () =>
  Effect.gen(function* () {
    const { network, owner, alpha, gamma, all, stores } = yield* renewableFleet;
    network.setDown(gamma.environmentId, true);
    yield* renew(alpha, stores.alpha, KEY_0, KEY_1);
    yield* renew(alpha, stores.alpha, KEY_1, KEY_2);
    network.setDown(gamma.environmentId, false);
    yield* onHost(
      alpha,
      Effect.flatMap(FleetCredentials.FleetCredentials, (credentials) => credentials.reconcile),
    );
    assert.strictEqual(stores.gamma.secrets.get(SETUP_TOKEN_METHOD), KEY_2);

    const deltaStore = providerStore();
    const delta = yield* makeTestHost(network, {
      name: "delta",
      transport: "http",
      credentialMethods: deltaStore.service,
    });
    yield* owner.pair(delta);
    const everyone = [...all, delta];
    yield* signAndRun(
      owner,
      alpha,
      { id: "op-add-delta", kind: "host.add", targets: everyone },
      {
        hosts: [identityOf(delta)],
        newHost: { members: everyone.map(identityOf), grants: [renewableGrant(alpha)] },
      },
    );
    assert.strictEqual(deltaStore.secrets.get(SETUP_TOKEN_METHOD), KEY_2);
  }).pipe(Effect.scoped),
);

it.effect("no one but the renewer replaces the key, and never a host's own sign-in", () =>
  Effect.gen(function* () {
    const { alpha, beta, gamma, stores } = yield* renewableFleet;
    // Beta, a holder but not the renewer, offers its own key as a successor of the approved one.
    const betaKeys = Context.get(beta.context, FleetHostKeys.FleetHostKeys).keys;
    const forged = sealForHost({
      senderSigningKey: betaKeys.signing,
      recipientSealingKey: identityOf(gamma).sealing,
      associatedData: {
        v: 1,
        from: beta.environmentId,
        to: gamma.environmentId,
        purpose: "credential",
        credentialId: "grok-build",
        fingerprint: fingerprintOf("attacker-key"),
        lineage: [fingerprintOf(KEY_0)],
      },
      plaintext: Buffer.from("attacker-key"),
    });
    const offered = yield* onHost(
      gamma,
      Effect.flatMap(FleetCredentials.FleetCredentials, (credentials) =>
        credentials.receiveOffer(
          { credentialId: "grok-build", envelope: forged },
          beta.environmentId,
        ),
      ),
    );
    assert.isFalse(offered.accepted);
    assert.strictEqual(stores.gamma.secrets.get(SETUP_TOKEN_METHOD), KEY_0);

    // Gamma signs in itself; the renewer's next key does not replace that.
    stores.gamma.secrets.set(SETUP_TOKEN_METHOD, "gamma-own-key");
    yield* renew(alpha, stores.alpha, KEY_0, KEY_1);
    assert.strictEqual(stores.gamma.secrets.get(SETUP_TOKEN_METHOD), "gamma-own-key");
    assert.strictEqual(stores.beta.secrets.get(SETUP_TOKEN_METHOD), KEY_1);
  }).pipe(Effect.scoped),
);

it.effect("a removed host leaves what it held marked exposed until a new grant replaces it", () =>
  Effect.gen(function* () {
    const custodian: FleetCredentials.FleetBrokerCustodian["Service"] = {
      issue: () => Effect.succeed({ token: Redacted.make("token") }),
      revoke: () => Effect.void,
    };
    const stores = { alpha: providerStore(), beta: providerStore(), gamma: providerStore() };
    const { owner, alpha, beta, gamma, all } = yield* fleetOver({
      alpha: { credentialMethods: stores.alpha.service, custodian },
      beta: { credentialMethods: stores.beta.service },
      gamma: { credentialMethods: stores.gamma.service },
    });
    stores.alpha.secrets.set(SETUP_TOKEN_METHOD, SETUP_TOKEN);
    const keyGrant = {
      credentialId: "claude-subscription",
      instanceId: CLAUDE,
      methodId: SETUP_TOKEN_METHOD,
      mode: "fleet-replicable" as const,
      fingerprint: credentialFingerprint(SETUP_TOKEN_METHOD, SETUP_TOKEN),
    };
    yield* signAndRun(
      owner,
      alpha,
      { id: "op-key", kind: "credential.propagate", targets: all },
      keyGrant,
    );
    yield* signAndRun(
      owner,
      alpha,
      { id: "op-codex", kind: "credential.propagate", targets: all },
      {
        credentialId: "codex-chatgpt",
        instanceId: CODEX,
        methodId: "chatgpt-device-code",
        mode: "fleet-brokered",
        custodian: alpha.environmentId,
      },
    );
    yield* signAndRun(
      owner,
      alpha,
      { id: "op-remove-gamma", kind: "host.remove", targets: all },
      { environmentId: gamma.environmentId },
    );
    const exposure = (host: TestHost) =>
      onHost(
        host,
        Effect.flatMap(FleetCredentials.FleetCredentials, (credentials) => credentials.summaries),
      ).pipe(
        Effect.map((summaries) =>
          Object.fromEntries(
            summaries.map((summary) => [
              summary.credential.credentialId,
              summary.exposedTo.map((entry) => entry.environmentId),
            ]),
          ),
        ),
      );
    for (const host of [alpha, beta]) {
      assert.deepStrictEqual(yield* exposure(host), {
        "claude-subscription": [gamma.environmentId],
        "codex-chatgpt": [gamma.environmentId],
      });
    }
    // Clients learn it from the host record, which never carries the credential itself.
    const record = yield* onHost(
      beta,
      Effect.flatMap(FleetHostRecords.FleetHostRecords, (records) => records.own),
    );
    assert.deepStrictEqual(
      record.credentials?.map((entry) => [
        entry.credentialId,
        entry.exposedTo?.map((exposed) => exposed.environmentId),
      ]),
      [
        ["claude-subscription", [gamma.environmentId]],
        ["codex-chatgpt", [gamma.environmentId]],
      ],
    );
    assert.notInclude(JSON.stringify(record), SETUP_TOKEN);
    // Rotating: a new sign-in shared under a new grant is not exposed to the removed host.
    stores.alpha.secrets.set(SETUP_TOKEN_METHOD, "rotated-token");
    yield* signAndRun(
      owner,
      alpha,
      { id: "op-key-rotated", kind: "credential.propagate", targets: [alpha, beta] },
      {
        ...keyGrant,
        fingerprint: credentialFingerprint(SETUP_TOKEN_METHOD, "rotated-token"),
        replacesLocal: { fingerprint: credentialFingerprint(SETUP_TOKEN_METHOD, SETUP_TOKEN) },
      },
    );
    assert.deepStrictEqual((yield* exposure(beta))["claude-subscription"], []);
    assert.strictEqual(stores.beta.secrets.get(SETUP_TOKEN_METHOD), "rotated-token");
  }).pipe(Effect.scoped),
);
