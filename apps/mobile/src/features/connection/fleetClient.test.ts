// @effect-diagnostics nodeBuiltinImport:off - Node's crypto stands in for the Android Keystore and is the hosts' verifier.
import * as NodeCrypto from "node:crypto";

import { EnvironmentId, type FleetHostRecord } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

const mocks = vi.hoisted(() => ({
  os: "android" as "android" | "ios",
  module: null as null | Record<string, unknown>,
}));

vi.mock("react-native", () => ({
  Platform: {
    get OS() {
      return mocks.os;
    },
  },
}));
vi.mock("expo", () => ({
  requireOptionalNativeModule: (name: string) =>
    name === "T3NativeControls" ? mocks.module : null,
}));
vi.mock("../../connection/runtime", () => ({ connectionAtomRuntime: {} }));
vi.mock("../../state/atom-registry", () => ({ appAtomRegistry: {} }));
vi.mock("../../state/server", () => ({ serverEnvironment: { providersValueAtom: () => null } }));

import {
  attachedHostsToJoin,
  installPhoneOwnerApproval,
  makeKeystoreSigner,
  type NativeFleetApprovalKey,
} from "./fleetClient";
import { ownerApprovalAvailable, provideOwnerApprovalSigner } from "./ownerApproval";

const ALPHA = EnvironmentId.make("alpha");
const BETA = EnvironmentId.make("beta");

/** The keystore as the app sees it: a public point out, signatures out, the private key never. */
function fakeKeystore(): NativeFleetApprovalKey & { readonly signed: Array<Uint8Array> } {
  const { privateKey, publicKey } = NodeCrypto.generateKeyPairSync("ec", { namedCurve: "P-256" });
  const signed: Array<Uint8Array> = [];
  return {
    signed,
    fleetApprovalPublicKey: async () =>
      new Uint8Array(publicKey.export({ format: "der", type: "spki" }).subarray(-65)),
    signFleetApproval: async (input) => {
      signed.push(input);
      return new Uint8Array(
        NodeCrypto.sign("sha256", input, { key: privateKey, dsaEncoding: "ieee-p1363" }),
      );
    },
  };
}

function verify(approval: string) {
  const [header, payload, signature] = approval.split(".") as [string, string, string];
  const jwk = JSON.parse(Buffer.from(header, "base64url").toString()).jwk;
  const ok = NodeCrypto.verify(
    "sha256",
    Buffer.from(`${header}.${payload}`),
    { key: NodeCrypto.createPublicKey({ key: jwk, format: "jwk" }), dsaEncoding: "ieee-p1363" },
    Buffer.from(signature, "base64url"),
  );
  return { ok, payload: JSON.parse(Buffer.from(payload, "base64url").toString()) };
}

afterEach(() => {
  provideOwnerApprovalSigner(null);
  mocks.os = "android";
  mocks.module = null;
});

describe("the phone's owner approvals", () => {
  it("sign with the keystore key after registering it on every target", async () => {
    const keystore = fakeKeystore();
    const registered: Array<string> = [];
    const signer = makeKeystoreSigner(keystore, {
      members: () => Effect.succeed({ members: [] }),
      hostRecord: () => Effect.succeed({} as FleetHostRecord),
      registerApprovalKey: (environmentId) =>
        Effect.sync(() => {
          registered.push(environmentId);
          return { keyId: "key" };
        }),
    });
    const proof = await signer({
      type: "respond",
      coordinator: ALPHA,
      operationId: "op-1",
      request: { kind: "agent.disable", instanceId: "codex" as never },
      interactionId: "ask-1",
      response: { type: "approval", approved: true },
      targets: [ALPHA, BETA],
    });
    const { ok, payload } = verify(proof.approval);
    expect(ok).toBe(true);
    expect(payload).toMatchObject({
      id: "op-1",
      kind: "agent.disable",
      targets: [ALPHA, BETA],
      body: { instanceId: "codex" },
    });
    expect(registered.toSorted()).toEqual([ALPHA, BETA]);
    expect(keystore.signed).toHaveLength(1);
  });

  it("are offered only where the keystore key exists", () => {
    mocks.module = { ...fakeKeystore() };
    expect(installPhoneOwnerApproval()).toBe(true);
    expect(ownerApprovalAvailable()).toBe(true);
    mocks.os = "ios";
    expect(installPhoneOwnerApproval()).toBe(false);
    expect(ownerApprovalAvailable()).toBe(false);
  });

  it("join the hosts an attach run connected, at their fleet origins", () => {
    expect(
      attachedHostsToJoin([
        { environmentId: "alpha", origin: "https://alpha.example.ts.net:8445", state: "connected" },
        { environmentId: "beta", origin: "https://beta.example.ts.net:8445", state: "offline" },
        { environmentId: "gamma", origin: "https://gamma.example.ts.net:8445", state: "connected" },
      ]),
    ).toEqual([
      { environmentId: "alpha", origin: "https://alpha.example.ts.net:8445" },
      { environmentId: "gamma", origin: "https://gamma.example.ts.net:8445" },
    ]);
  });
});
