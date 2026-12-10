import { assert, it } from "@effect/vitest";
import { EnvironmentId, ProviderInstanceId, type FleetOperation } from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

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
import { credentialFingerprint, sealForHost } from "./fleetCrypto.ts";
import * as FleetCredentials from "./FleetCredentials.ts";
import * as FleetHostKeys from "./FleetHostKeys.ts";
import * as FleetHostRecords from "./FleetHostRecords.ts";
import * as FleetOperations from "./FleetOperations.ts";
import * as FleetStore from "./FleetStore.ts";
import { InProcessFleetNetwork } from "./FleetTransport.ts";

const INSTANCE = ProviderInstanceId.make("claudeAgent");
const VARIABLE = "ANTHROPIC_API_KEY";
const METHOD = `env:${VARIABLE}`;
const KEY = "sk-fleet-test-key-0001";
const OTHER_KEY = "sk-someone-elses-key-0002";

const grant = (overrides: Partial<FleetCredentials.CredentialGrant> = {}) =>
  ({
    credentialId: "claude-console",
    instanceId: INSTANCE,
    methodId: METHOD,
    mode: "fleet-replicable",
    fingerprint: credentialFingerprint(METHOD, KEY),
    ...overrides,
  }) satisfies FleetCredentials.CredentialGrant;

const nowSeconds = Clock.currentTimeMillis.pipe(Effect.map((ms) => Math.floor(ms / 1_000)));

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

const hostAdd = (
  added: ReadonlyArray<TestHost>,
  members: ReadonlyArray<TestHost>,
  grants: ReadonlyArray<FleetCredentials.CredentialGrant> = [],
) => ({
  hosts: added.map(identityOf),
  newHost: { members: members.map(identityOf), grants },
});

const fleetOf = (options: Partial<Record<string, Partial<TestHostOptions>>> = {}) =>
  Effect.gen(function* () {
    const network = new InProcessFleetNetwork();
    const hosts: Array<TestHost> = [];
    for (const name of ["alpha", "beta", "gamma"]) {
      hosts.push(yield* makeTestHost(network, { name, ...options[name] }));
    }
    const owner = makeTestOwner();
    for (const host of hosts) yield* owner.pair(host);
    const formed = yield* signAndRun(
      owner,
      hosts[0]!,
      { id: "op-form", kind: "host.add", targets: hosts },
      hostAdd(hosts, hosts),
    );
    assert.strictEqual(formed.phase, "succeeded");
    const [alpha, beta, gamma] = hosts as [TestHost, TestHost, TestHost];
    return { network, owner, alpha, beta, gamma, all: hosts };
  });

const setKey = (host: TestHost, value: string) =>
  onHost(
    host,
    Effect.flatMap(ServerSettings.ServerSettingsService, (settings) =>
      settings.updateProviderInstance({
        operation: "upsert",
        instanceId: INSTANCE,
        instance: {
          driver: "claudeAgent" as never,
          environment: [{ name: VARIABLE, value, sensitive: true }],
        },
      }),
    ),
  );

const keyOn = (host: TestHost) =>
  onHost(
    host,
    Effect.flatMap(ServerSettings.ServerSettingsService, (settings) => settings.getSettings),
  ).pipe(
    Effect.map(
      (settings) =>
        settings.providerInstances[INSTANCE]?.environment?.find(
          (variable) => variable.name === VARIABLE,
        )?.value,
    ),
  );

const phases = (operation: FleetOperation, hosts: ReadonlyArray<TestHost>) =>
  hosts.map((host) => operation.hosts[host.environmentId]?.phase);

const grantsOn = (host: TestHost) =>
  onHost(
    host,
    Effect.flatMap(FleetCredentials.FleetCredentials, (credentials) => credentials.grants),
  );

const standingFor = (host: TestHost, credentialId: string) =>
  grantsOn(host).pipe(
    Effect.map((grants) => grants.find((entry) => entry.grant.credentialId === credentialId)),
  );

/** The parent hotfix moves the grant file aside and leaves the local value. */
const removeGrant = (host: TestHost, credentialId: string) =>
  onHost(
    host,
    Effect.flatMap(FleetStore.FleetStore, (store) => store.remove("grants", credentialId)),
  );

/** Every record and stored document of a host, as text, to check a secret never lands in one. */
const everythingStored = (host: TestHost) =>
  onHost(
    host,
    Effect.gen(function* () {
      const store = yield* FleetStore.FleetStore;
      const records = yield* FleetHostRecords.FleetHostRecords;
      const documents = yield* Effect.forEach(
        ["operations", "deliveries", "applied", "grants", "members"] as const,
        (collection) => store.list(collection, Schema.Unknown),
      );
      return JSON.stringify([documents, yield* records.own]);
    }),
  );

it.effect("sharing to only the hosts that lack the key still reaches them from the signed-in host", () =>
  Effect.gen(function* () {
    const { owner, alpha, all } = yield* fleetOf();
    yield* setKey(alpha, KEY);
    const missing = all.filter((host) => host !== alpha);
    const operation = yield* signAndRun(
      owner,
      alpha,
      { id: "op-key-missing", kind: "credential.propagate", targets: missing },
      grant(),
    );
    assert.deepStrictEqual(phases(operation, missing), missing.map(() => "succeeded"));
    for (const host of all) assert.strictEqual(yield* keyOn(host), KEY);
  }),
);

it.effect("a key signed in on one host reaches every host, sealed, and nowhere else", () =>
  Effect.gen(function* () {
    const { owner, alpha, all } = yield* fleetOf();
    yield* setKey(alpha, KEY);
    const operation = yield* signAndRun(
      owner,
      alpha,
      { id: "op-key", kind: "credential.propagate", targets: all },
      grant(),
    );
    assert.deepStrictEqual(phases(operation, all), ["succeeded", "succeeded", "succeeded"]);
    for (const host of all) assert.strictEqual(yield* keyOn(host), KEY);
    for (const host of all) assert.notInclude(yield* everythingStored(host), KEY);
  }).pipe(Effect.scoped),
);

it.effect("a host added later receives the key from the members with no client involved", () =>
  Effect.gen(function* () {
    const { network, owner, alpha, all } = yield* fleetOf();
    yield* setKey(alpha, KEY);
    yield* signAndRun(
      owner,
      alpha,
      { id: "op-key", kind: "credential.propagate", targets: all },
      grant(),
    );
    const delta = yield* makeTestHost(network, { name: "delta" });
    yield* owner.pair(delta);
    const everyone = [...all, delta];
    const added = yield* signAndRun(
      owner,
      alpha,
      { id: "op-add-delta", kind: "host.add", targets: everyone },
      hostAdd([delta], everyone, [grant()]),
    );
    assert.strictEqual(added.phase, "succeeded");
    assert.strictEqual(yield* keyOn(delta), KEY);
  }).pipe(Effect.scoped),
);

it.effect("a host keeps a different local key unless the approval names it", () =>
  Effect.gen(function* () {
    const { owner, alpha, beta, gamma, all } = yield* fleetOf();
    yield* setKey(alpha, KEY);
    yield* setKey(gamma, OTHER_KEY);
    const kept = yield* signAndRun(
      owner,
      alpha,
      { id: "op-key", kind: "credential.propagate", targets: all },
      grant(),
    );
    assert.deepStrictEqual(phases(kept, all), ["succeeded", "succeeded", "needs-user"]);
    assert.strictEqual(yield* keyOn(gamma), OTHER_KEY);
    const replaced = yield* signAndRun(
      owner,
      alpha,
      { id: "op-key-replace", kind: "credential.propagate", targets: all },
      grant({ replacesLocal: { fingerprint: credentialFingerprint(METHOD, OTHER_KEY) } }),
    );
    assert.deepStrictEqual(phases(replaced, all), ["succeeded", "succeeded", "succeeded"]);
    assert.strictEqual(yield* keyOn(gamma), KEY);
    assert.strictEqual(yield* keyOn(beta), KEY);
  }).pipe(Effect.scoped),
);

it.effect("the tap that shares a sign-in replaces every host's older key for that agent", () =>
  Effect.gen(function* () {
    const { owner, alpha, beta, gamma, all } = yield* fleetOf();
    yield* setKey(alpha, KEY);
    // Two Macs kept different keys from earlier sign-ins (rc9: mack and macked).
    yield* setKey(beta, "sk-older-mack-0123456789abcdef");
    yield* setKey(gamma, OTHER_KEY);
    const shared = yield* signAndRun(
      owner,
      alpha,
      { id: "op-share", kind: "credential.propagate", targets: all },
      grant({ replacesAnyLocal: true }),
    );
    assert.deepStrictEqual(phases(shared, all), ["succeeded", "succeeded", "succeeded"]);
    assert.strictEqual(yield* keyOn(beta), KEY);
    assert.strictEqual(yield* keyOn(gamma), KEY);
  }).pipe(Effect.scoped),
);

it.effect("a member cannot slip its own key into an offer under the fleet's grant", () =>
  Effect.gen(function* () {
    const { owner, alpha, beta, gamma, all } = yield* fleetOf();
    yield* setKey(alpha, KEY);
    yield* signAndRun(
      owner,
      alpha,
      { id: "op-key", kind: "credential.propagate", targets: all },
      grant(),
    );
    const betaKeys = Context.get(beta.context, FleetHostKeys.FleetHostKeys).keys;
    const sealed = (fingerprint: string) =>
      sealForHost({
        senderSigningKey: betaKeys.signing,
        recipientSealingKey: identityOf(gamma).sealing,
        associatedData: {
          v: 1,
          from: beta.environmentId,
          to: gamma.environmentId,
          purpose: "credential",
          credentialId: "claude-console",
          fingerprint,
        },
        plaintext: Buffer.from(OTHER_KEY),
      });
    const offer = (envelope: string) =>
      onHost(
        gamma,
        Effect.flatMap(FleetCredentials.FleetCredentials, (credentials) =>
          credentials.receiveOffer(
            { credentialId: "claude-console", envelope },
            beta.environmentId,
          ),
        ),
      );
    assert.isFalse((yield* offer(sealed(grant().fingerprint))).accepted);
    assert.isFalse((yield* offer(sealed(credentialFingerprint(METHOD, OTHER_KEY)))).accepted);
    assert.strictEqual(yield* keyOn(gamma), KEY);
  }).pipe(Effect.scoped),
);

const KEY_B = "sk-fleet-replaced-key-0002";
const KEY_C = "sk-fleet-replaced-key-0003";
const KEY_X = "sk-host-own-signin-xxxx01";
const REFUSED = "The credential does not match the approved one.";

it.effect("a sign-in shared from the host that holds it replaces the previously shared copy", () =>
  Effect.gen(function* () {
    const { network, owner, alpha, beta, gamma, all } = yield* fleetOf();
    yield* setKey(alpha, KEY);
    yield* signAndRun(
      owner,
      alpha,
      { id: "op-key-a", kind: "credential.propagate", targets: all },
      grant(),
    );
    const delta = yield* makeTestHost(network, { name: "delta" });
    yield* owner.pair(delta);
    const withDelta = [...all, delta];
    const added = yield* signAndRun(
      owner,
      alpha,
      { id: "op-add-delta", kind: "host.add", targets: withDelta },
      hostAdd([delta], withDelta, [grant()]),
    );
    assert.strictEqual(added.phase, "succeeded");
    assert.strictEqual(yield* keyOn(delta), KEY);

    yield* setKey(delta, KEY_B);
    const fingerprintA = credentialFingerprint(METHOD, KEY);
    const fingerprintB = credentialFingerprint(METHOD, KEY_B);
    const sharedB = yield* signAndRun(
      owner,
      delta,
      { id: "op-key-b", kind: "credential.propagate", targets: withDelta },
      grant({ fingerprint: fingerprintB }),
    );
    assert.deepStrictEqual(phases(sharedB, withDelta), [
      "succeeded",
      "succeeded",
      "succeeded",
      "succeeded",
    ]);
    for (const host of [alpha, beta, gamma]) {
      assert.strictEqual(yield* keyOn(host), KEY_B);
      const entry = yield* standingFor(host, "claude-console");
      assert.strictEqual(entry?.grant.fingerprint, fingerprintB);
      assert.deepStrictEqual(entry?.lineage, [fingerprintA]);
    }

    yield* setKey(delta, KEY_C);
    const fingerprintC = credentialFingerprint(METHOD, KEY_C);
    const sharedC = yield* signAndRun(
      owner,
      delta,
      { id: "op-key-c", kind: "credential.propagate", targets: withDelta },
      grant({ fingerprint: fingerprintC }),
    );
    assert.strictEqual(sharedC.phase, "succeeded");
    for (const host of [alpha, beta, gamma]) {
      assert.strictEqual(yield* keyOn(host), KEY_C);
      const entry = yield* standingFor(host, "claude-console");
      assert.deepStrictEqual(entry?.lineage, [fingerprintA, fingerprintB]);
      assert.strictEqual(entry?.grant.fingerprint, fingerprintC);
    }
  }).pipe(Effect.scoped),
);

it.effect(
  "a share installs when the standing grant is absent, and the grant it writes still yields to the next share",
  () =>
    Effect.gen(function* () {
      const { owner, alpha, beta, gamma, all } = yield* fleetOf();
      yield* setKey(alpha, KEY);
      yield* signAndRun(
        owner,
        alpha,
        { id: "op-key-a", kind: "credential.propagate", targets: all },
        grant(),
      );
      // The grant file is gone. The previously shared value is still on the host.
      yield* removeGrant(beta, "claude-console");
      yield* removeGrant(gamma, "claude-console");
      assert.strictEqual(yield* standingFor(beta, "claude-console"), undefined);
      assert.strictEqual(yield* keyOn(beta), KEY);
      assert.strictEqual(yield* keyOn(gamma), KEY);

      const fingerprintB = credentialFingerprint(METHOD, KEY_B);
      yield* setKey(alpha, KEY_B);
      const blocked = yield* signAndRun(
        owner,
        alpha,
        { id: "op-key-b-plain", kind: "credential.propagate", targets: all },
        grant({ fingerprint: fingerprintB }),
      );
      assert.deepStrictEqual(phases(blocked, [beta, gamma]), ["needs-user", "needs-user"]);
      assert.strictEqual(yield* keyOn(beta), KEY);
      assert.strictEqual(yield* keyOn(gamma), KEY);

      const shared = yield* signAndRun(
        owner,
        alpha,
        { id: "op-key-b", kind: "credential.propagate", targets: all },
        grant({ fingerprint: fingerprintB, replacesAnyLocal: true }),
      );
      // The sender already held this key, so the plain share wrote the grant there. A second
      // approval of that same credential can sort older and be skipped. The hosts whose grant
      // file was removed are the ones this approval has to install.
      const senderPhase = phases(shared, [alpha])[0];
      assert.ok(senderPhase === "succeeded" || senderPhase === "skipped");
      assert.deepStrictEqual(phases(shared, [beta, gamma]), ["succeeded", "succeeded"]);
      assert.strictEqual(yield* keyOn(alpha), KEY_B);
      for (const host of [beta, gamma]) {
        assert.strictEqual(yield* keyOn(host), KEY_B);
        const entry = yield* standingFor(host, "claude-console");
        assert.strictEqual(entry?.grant.fingerprint, fingerprintB);
        assert.strictEqual(entry?.grant.renewer, undefined);
        assert.strictEqual(entry?.lineage, undefined);
      }

      const fingerprintC = credentialFingerprint(METHOD, KEY_C);
      yield* setKey(alpha, KEY_C);
      const again = yield* signAndRun(
        owner,
        alpha,
        { id: "op-key-c", kind: "credential.propagate", targets: all },
        grant({ fingerprint: fingerprintC }),
      );
      assert.strictEqual(again.phase, "succeeded");
      for (const host of [beta, gamma]) {
        assert.strictEqual(yield* keyOn(host), KEY_C);
        const entry = yield* standingFor(host, "claude-console");
        assert.strictEqual(entry?.grant.fingerprint, fingerprintC);
        assert.deepStrictEqual(entry?.lineage, [fingerprintB]);
      }
    }).pipe(Effect.scoped),
);

it.effect("a host's own sign-in stays until the approval names that key", () =>
  Effect.gen(function* () {
    const { network, owner, alpha, beta, gamma, all } = yield* fleetOf();
    yield* setKey(alpha, KEY);
    yield* signAndRun(
      owner,
      alpha,
      { id: "op-key-a", kind: "credential.propagate", targets: all },
      grant(),
    );
    const delta = yield* makeTestHost(network, { name: "delta" });
    yield* owner.pair(delta);
    const withDelta = [...all, delta];
    yield* signAndRun(
      owner,
      alpha,
      { id: "op-add-delta", kind: "host.add", targets: withDelta },
      hostAdd([delta], withDelta, [grant()]),
    );
    yield* setKey(gamma, KEY_X);
    yield* setKey(delta, KEY_B);
    const fingerprintB = credentialFingerprint(METHOD, KEY_B);
    const shared = yield* signAndRun(
      owner,
      delta,
      { id: "op-key-b", kind: "credential.propagate", targets: withDelta },
      grant({ fingerprint: fingerprintB }),
    );
    assert.deepStrictEqual(phases(shared, [alpha, beta, gamma]), [
      "succeeded",
      "succeeded",
      "needs-user",
    ]);
    assert.strictEqual(yield* keyOn(gamma), KEY_X);
    assert.strictEqual(yield* keyOn(alpha), KEY_B);
    assert.strictEqual(yield* keyOn(beta), KEY_B);
    const kept = yield* standingFor(gamma, "claude-console");
    assert.strictEqual(kept?.grant.fingerprint, credentialFingerprint(METHOD, KEY));
    assert.strictEqual(
      shared.hosts[gamma.environmentId]?.detail,
      "This host has a different credential than the approval replaces; approve replacing it again.",
    );
  }).pipe(Effect.scoped),
);

it.effect(REFUSED, () =>
  Effect.gen(function* () {
    const { network, owner, alpha, beta, gamma, all } = yield* fleetOf();
    yield* setKey(alpha, KEY);
    yield* signAndRun(
      owner,
      alpha,
      { id: "op-key-a", kind: "credential.propagate", targets: all },
      grant(),
    );
    const outsider = yield* makeTestHost(network, { name: "outsider" });
    const fingerprintB = credentialFingerprint(METHOD, KEY_B);
    const seal = (
      sender: TestHost,
      signingKey: Parameters<typeof sealForHost>[0]["senderSigningKey"],
      fingerprint: string,
      plaintext: string,
    ) =>
      sealForHost({
        senderSigningKey: signingKey,
        recipientSealingKey: identityOf(gamma).sealing,
        associatedData: {
          v: 1,
          from: sender.environmentId,
          to: gamma.environmentId,
          purpose: "credential",
          credentialId: "claude-console",
          fingerprint,
        },
        plaintext: Buffer.from(plaintext),
      });
    const apply = (envelope: string, from: TestHost) =>
      onHost(
        gamma,
        Effect.flatMap(FleetCredentials.FleetCredentials, (credentials) =>
          credentials.applyGrant({
            grant: grant({ fingerprint: fingerprintB }),
            holders: all.map((host) => host.environmentId),
            approvalId: `op-${from.name}`,
            envelope,
            from: from.environmentId,
          }),
        ),
      );
    const outsiderKeys = Context.get(outsider.context, FleetHostKeys.FleetHostKeys).keys;
    const unpinned = yield* apply(
      seal(outsider, outsiderKeys.signing, fingerprintB, KEY_B),
      outsider,
    );
    assert.strictEqual(unpinned.phase, "failed");
    assert.strictEqual(unpinned.detail, REFUSED);
    const betaKeys = Context.get(beta.context, FleetHostKeys.FleetHostKeys).keys;
    const mismatched = yield* apply(seal(beta, betaKeys.signing, fingerprintB, OTHER_KEY), beta);
    assert.strictEqual(mismatched.phase, "failed");
    assert.strictEqual(mismatched.detail, REFUSED);
    assert.strictEqual(yield* keyOn(gamma), KEY);
    const entry = yield* standingFor(gamma, "claude-console");
    assert.strictEqual(entry?.grant.fingerprint, credentialFingerprint(METHOD, KEY));
    assert.strictEqual(entry?.lineage, undefined);
  }).pipe(Effect.scoped),
);

it.effect(
  "a host whose policy manages the variable answers needs-user, never a change request",
  () =>
    Effect.gen(function* () {
      const { owner, alpha, beta, gamma, all } = yield* fleetOf({
        gamma: {
          policy: {
            schemaVersion: 1,
            organization: "Example Corp",
            limits: { maxRuntimeMode: "auto-accept-edits" },
          },
        },
      });
      yield* setKey(alpha, KEY);
      const operation = yield* signAndRun(
        owner,
        alpha,
        { id: "op-key", kind: "credential.propagate", targets: all },
        grant(),
      );
      assert.deepStrictEqual(phases(operation, [alpha, beta]), ["succeeded", "succeeded"]);
      assert.strictEqual(operation.hosts[gamma.environmentId]?.phase, "needs-user");
      assert.strictEqual(
        operation.hosts[gamma.environmentId]?.reason,
        "credential-locked-by-policy",
      );
      assert.strictEqual(yield* keyOn(gamma), undefined);
    }).pipe(Effect.scoped),
);

it.effect("a host that came back with new keys receives nothing", () =>
  Effect.gen(function* () {
    const { network, owner, alpha, beta, all } = yield* fleetOf();
    yield* setKey(alpha, KEY);
    const rekeyed = yield* makeTestHost(network, { name: "gamma" });
    yield* owner.pair(rekeyed);
    const operation = yield* signAndRun(
      owner,
      alpha,
      { id: "op-key", kind: "credential.propagate", targets: all },
      grant(),
    );
    assert.deepStrictEqual(phases(operation, [alpha, beta]), ["succeeded", "succeeded"]);
    assert.notStrictEqual(operation.hosts[rekeyed.environmentId]?.phase, "succeeded");
    assert.strictEqual(yield* keyOn(rekeyed), undefined);
  }).pipe(Effect.scoped),
);

it.effect("a removed host stops being a holder on every member", () =>
  Effect.gen(function* () {
    const { owner, alpha, beta, gamma, all } = yield* fleetOf();
    yield* setKey(alpha, KEY);
    yield* signAndRun(
      owner,
      alpha,
      { id: "op-key", kind: "credential.propagate", targets: all },
      grant(),
    );
    yield* signAndRun(
      owner,
      alpha,
      { id: "op-remove", kind: "host.remove", targets: all },
      { environmentId: gamma.environmentId },
    );
    for (const host of [alpha, beta]) {
      const grants = yield* onHost(
        host,
        Effect.flatMap(FleetCredentials.FleetCredentials, (credentials) => credentials.grants),
      );
      assert.deepStrictEqual(
        grants.map((entry) => entry.holders.includes(EnvironmentId.make(gamma.environmentId))),
        [false],
      );
    }
  }).pipe(Effect.scoped),
);
