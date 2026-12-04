// @effect-diagnostics nodeBuiltinImport:off - Node's crypto is the hosts' verifier (apps/server fleetCrypto).
import * as NodeCrypto from "node:crypto";

import {
  EnvironmentId,
  FleetError,
  ProviderInstanceId,
  type FleetHostRecord,
  type FleetMember,
} from "@t3tools/contracts";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";

import {
  FLEET_APPROVAL_TYP,
  approvalBody,
  makeFleetApprover,
  makeOwnerApprove,
  type FleetDeviceKey,
} from "./ownerApproval.ts";
import { joinAttachedHosts, joinRetryDelayMs } from "./joinAttachedHosts.ts";

const ALPHA = EnvironmentId.make("alpha");
const BETA = EnvironmentId.make("beta");
const CLAUDE = ProviderInstanceId.make("claudeAgent");

/** A WebCrypto device key, as the web client keeps it: the private half cannot be exported. */
async function webCryptoKey(): Promise<FleetDeviceKey & { readonly extractable: boolean }> {
  const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, [
    "sign",
    "verify",
  ]);
  const jwk = await crypto.subtle.exportKey("jwk", pair.publicKey);
  return {
    jwk: { kty: "EC", crv: "P-256", x: jwk.x!, y: jwk.y! },
    extractable: pair.privateKey.extractable,
    signBytes: async (input) =>
      new Uint8Array(
        await crypto.subtle.sign(
          { name: "ECDSA", hash: "SHA-256" },
          pair.privateKey,
          input as Uint8Array<ArrayBuffer>,
        ),
      ),
  };
}

const decodePart = (part: string) => JSON.parse(Buffer.from(part, "base64url").toString("utf8"));

/** The host's check (apps/server fleetCrypto.verifyJws): the key in the header signed it. */
function verify(approval: string) {
  const [header, payload, signature] = approval.split(".") as [string, string, string];
  const decodedHeader = decodePart(header);
  const ok = NodeCrypto.verify(
    "sha256",
    Buffer.from(`${header}.${payload}`),
    {
      key: NodeCrypto.createPublicKey({ key: decodedHeader.jwk, format: "jwk" }),
      dsaEncoding: "ieee-p1363",
    },
    Buffer.from(signature, "base64url"),
  );
  return { ok, header: decodedHeader, payload: decodePart(payload) };
}

const member = (environmentId: EnvironmentId): FleetMember =>
  ({ environmentId, name: environmentId }) as unknown as FleetMember;

function stubRpc(options: { readonly record?: Partial<FleetHostRecord> } = {}) {
  const registered: Array<EnvironmentId> = [];
  const rpc = {
    members: () => Effect.succeed({ members: [member(ALPHA), member(BETA)] }),
    hostRecord: () =>
      Effect.succeed({
        environmentId: ALPHA,
        name: "alpha",
        providers: [],
        ...options.record,
      } as unknown as FleetHostRecord),
    registerApprovalKey: (environmentId: EnvironmentId) =>
      Effect.sync(() => {
        registered.push(environmentId);
        return { keyId: "key" };
      }),
  };
  return { rpc, registered };
}

describe("owner approvals", () => {
  it.effect("signs a JWS the hosts verify, with a key that cannot be exported", () =>
    Effect.gen(function* () {
      const key = yield* Effect.promise(webCryptoKey);
      expect(key.extractable).toBe(false);
      const approval = yield* makeFleetApprover(key).sign({
        v: 1,
        id: "op-1",
        kind: "agent.enable",
        targets: [ALPHA],
        iat: 1,
        body: { driver: "cursor" },
      });
      const verified = verify(approval);
      expect(verified.ok).toBe(true);
      expect(verified.header).toEqual({ typ: FLEET_APPROVAL_TYP, alg: "ES256", jwk: key.jwk });
      expect(verified.payload.body).toEqual({ driver: "cursor" });
    }),
  );

  it.effect("approves exactly the change for every member, registering the key on each", () =>
    Effect.gen(function* () {
      const key = yield* Effect.promise(webCryptoKey);
      const { rpc, registered } = stubRpc();
      const approve = makeOwnerApprove({
        rpc,
        approver: Effect.succeed(makeFleetApprover(key)),
        coordinator: () => ALPHA,
      });
      const proof = yield* approve({ kind: "agent.enable", driver: "cursor" as never }, undefined);
      const { ok, payload } = verify(proof.approval);
      expect(ok).toBe(true);
      expect(payload).toMatchObject({
        v: 1,
        kind: "agent.enable",
        targets: [ALPHA, BETA],
        body: { driver: "cursor" },
      });
      expect(payload.exp - payload.iat).toBe(600);
      expect(registered.toSorted()).toEqual([ALPHA, BETA]);
    }),
  );

  it.effect("approving a waiting change carries that operation's id and its hosts", () =>
    Effect.gen(function* () {
      const key = yield* Effect.promise(webCryptoKey);
      const approve = makeOwnerApprove({
        rpc: stubRpc().rpc,
        approver: Effect.succeed(makeFleetApprover(key)),
        coordinator: () => ALPHA,
      });
      const proof = yield* approve(
        { kind: "agent.disable", instanceId: CLAUDE },
        [BETA],
        "op-waiting",
      );
      expect(verify(proof.approval).payload).toMatchObject({ id: "op-waiting", targets: [BETA] });
    }),
  );

  it.effect("shares the coordinator's sign-in the way its host says it may be shared", () =>
    Effect.gen(function* () {
      const key = yield* Effect.promise(webCryptoKey);
      const { rpc } = stubRpc({
        record: {
          providers: [
            {
              instanceId: CLAUDE,
              driver: "claudeAgent",
              enabled: true,
              installed: true,
              auth: { status: "authenticated", scope: "fleet-brokered", keyFingerprint: "fp-1" },
            },
          ] as unknown as FleetHostRecord["providers"],
        },
      });
      const approve = makeOwnerApprove({
        rpc,
        approver: Effect.succeed(makeFleetApprover(key)),
        coordinator: () => ALPHA,
      });
      const proof = yield* approve(
        { kind: "credential.propagate", instanceId: CLAUDE, methodId: "oauth" },
        undefined,
      );
      const body = verify(proof.approval).payload.body;
      expect(body).toMatchObject({
        instanceId: CLAUDE,
        methodId: "oauth",
        mode: "fleet-brokered",
        fingerprint: "fp-1",
        custodian: ALPHA,
      });
      expect(body.credentialId).toMatch(/^claudeAgent-fleet-/);
      expect(body.kind).toBeUndefined();
    }),
  );

  it.effect("shares a sign-in on a phone runtime, whose crypto is only the app's polyfill", () =>
    Effect.gen(function* () {
      // The phone's key lives in the platform keystore, so signing needs no Web Crypto.
      const { privateKey, publicKey } = NodeCrypto.generateKeyPairSync("ec", {
        namedCurve: "P-256",
      });
      const jwk = publicKey.export({ format: "jwk" });
      const phoneKey: FleetDeviceKey = {
        jwk: { kty: "EC", crv: "P-256", x: jwk.x!, y: jwk.y! },
        signBytes: async (input) =>
          new Uint8Array(
            NodeCrypto.sign("sha256", input, { key: privateKey, dsaEncoding: "ieee-p1363" }),
          ),
      };
      const { rpc } = stubRpc({
        record: {
          providers: [
            {
              instanceId: CLAUDE,
              driver: "claudeAgent",
              enabled: true,
              installed: true,
              auth: { status: "authenticated", scope: "fleet-replicable", keyFingerprint: "fp-1" },
            },
          ] as unknown as FleetHostRecord["providers"],
        },
      });
      const approve = makeOwnerApprove({
        rpc,
        approver: Effect.succeed(makeFleetApprover(phoneKey)),
        coordinator: () => ALPHA,
      });
      const share = approve(
        { kind: "credential.propagate", instanceId: CLAUDE, methodId: "oauth" },
        undefined,
      );
      const native = Object.getOwnPropertyDescriptor(globalThis, "crypto")!;
      const withCrypto = <A, E>(value: unknown, effect: Effect.Effect<A, E>) =>
        Effect.acquireUseRelease(
          Effect.sync(() =>
            Object.defineProperty(globalThis, "crypto", { value, configurable: true }),
          ),
          () => effect,
          () => Effect.sync(() => Object.defineProperty(globalThis, "crypto", native)),
        );
      // Hermes: no crypto at all. This is the "getRandomValues of undefined" the phone showed.
      const bare = yield* Effect.exit(
        withCrypto(
          undefined,
          Effect.suspend(() => share),
        ),
      );
      expect(bare._tag).toBe("Failure");
      // What apps/mobile's crypto-polyfill installs, and nothing else.
      const polyfill = {
        getRandomValues: <T extends ArrayBufferView>(array: T) =>
          NodeCrypto.getRandomValues(array as never) as T,
        randomUUID: () => NodeCrypto.randomUUID(),
      };
      const proof = yield* withCrypto(
        polyfill,
        Effect.suspend(() => share),
      );
      expect(verify(proof.approval).ok).toBe(true);
    }),
  );

  it.effect("refuses to share a sign-in the coordinator does not hold", () =>
    Effect.gen(function* () {
      const key = yield* Effect.promise(webCryptoKey);
      const approve = makeOwnerApprove({
        rpc: stubRpc().rpc,
        approver: Effect.succeed(makeFleetApprover(key)),
        coordinator: () => ALPHA,
      });
      const error = yield* Effect.flip(
        approve({ kind: "credential.propagate", instanceId: CLAUDE, methodId: "oauth" }, [BETA]),
      );
      expect(error).toBeInstanceOf(FleetError);
      expect(error.reason).toBe("invalid");
    }),
  );

  it("states a shared sign-in's replacement as any older key for that agent", () => {
    expect(
      approvalBody({
        kind: "credential.propagate",
        instanceId: CLAUDE,
        methodId: "oauth",
        mode: "fleet-replicable",
        replace: true,
      }),
    ).toEqual({
      instanceId: CLAUDE,
      methodId: "oauth",
      mode: "fleet-replicable",
      replacesAnyLocal: true,
    });
  });

  it("states a replacement as the local key it replaces", () => {
    expect(
      approvalBody({
        kind: "credential.propagate",
        instanceId: CLAUDE,
        methodId: "oauth",
        credentialId: "c",
        mode: "fleet-replicable",
        replace: true,
        replacesFingerprint: "old",
      }),
    ).toEqual({
      instanceId: CLAUDE,
      methodId: "oauth",
      credentialId: "c",
      mode: "fleet-replicable",
      replacesLocal: { fingerprint: "old" },
    });
  });

  it.effect("joins attached hosts with a host.add the device key signed", () =>
    Effect.gen(function* () {
      const key = yield* Effect.promise(webCryptoKey);
      const signing = { kty: "EC", crv: "P-256", x: key.jwk.x, y: key.jwk.y };
      const started: Array<string> = [];
      const operation = yield* joinAttachedHosts({
        approver: makeFleetApprover(key),
        hosts: [
          { environmentId: ALPHA, origin: "https://alpha.example:8445" },
          { environmentId: BETA, origin: "https://beta.example:8445" },
        ],
        rpc: {
          registerApprovalKey: () => Effect.succeed({ keyId: "key" }),
          members: () => Effect.succeed({ members: [] }),
          hostRecord: (environmentId) =>
            Effect.succeed({
              environmentId,
              name: environmentId,
              hostKeys: { signing, sealing: signing },
            } as unknown as FleetHostRecord),
          startOperation: (_coordinator, input) =>
            Effect.sync(() => {
              started.push(input.proof.approval);
              return { id: "op" } as never;
            }),
        },
      });
      expect(operation).toBeDefined();
      const { ok, payload } = verify(started[0]!);
      expect(ok).toBe(true);
      expect(payload.kind).toBe("host.add");
      expect(payload.body.hosts.map((host: { origin: string }) => host.origin)).toEqual([
        "https://alpha.example:8445",
        "https://beta.example:8445",
      ]);
    }),
  );

  it.effect("fails, rather than joining nothing, when the attached hosts do not answer", () =>
    Effect.gen(function* () {
      const key = yield* Effect.promise(webCryptoKey);
      const unreachable = () =>
        Effect.fail(new FleetError({ reason: "unavailable", detail: "down" }));
      const result = yield* joinAttachedHosts({
        approver: makeFleetApprover(key),
        hosts: [
          { environmentId: ALPHA, origin: "https://alpha.example:8445" },
          { environmentId: BETA, origin: "https://beta.example:8445" },
        ],
        rpc: {
          registerApprovalKey: unreachable,
          members: unreachable,
          hostRecord: unreachable,
          startOperation: unreachable,
        },
      }).pipe(Effect.flip);
      expect(result.reason).toBe("unavailable");
    }),
  );
});

describe("join retry", () => {
  it("backs off from 30 seconds, doubling, up to 5 minutes", () => {
    expect([1, 2, 3, 4, 5, 20].map(joinRetryDelayMs)).toEqual([
      30_000, 60_000, 120_000, 240_000, 300_000, 300_000,
    ]);
  });
});
