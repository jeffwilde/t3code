// @effect-diagnostics nodeBuiltinImport:off - Node's crypto is the hosts' verifier (apps/server fleetCrypto).
import * as NodeCrypto from "node:crypto";

import { makeFleetApprover } from "@t3tools/client-runtime/fleet";
import * as Effect from "effect/Effect";
import { describe, expect, it } from "@effect/vitest";

import {
  loadOrCreateDeviceApprovalKey,
  type ApprovalKeyStore,
  type StoredApprovalKey,
} from "./deviceApprovalKey";

function memoryStore() {
  let stored: StoredApprovalKey | null = null;
  const store: ApprovalKeyStore = {
    get: async () => stored,
    put: async (key) => {
      stored = key;
    },
  };
  return { store, stored: () => stored };
}

describe("the browser's approval key", () => {
  it("is made once, kept, and its private half cannot be exported", async () => {
    const memory = memoryStore();
    const first = await loadOrCreateDeviceApprovalKey(memory.store);
    const again = await loadOrCreateDeviceApprovalKey(memory.store);
    expect(again.jwk).toEqual(first.jwk);
    const kept = memory.stored()!;
    expect(kept.privateKey.extractable).toBe(false);
    await expect(crypto.subtle.exportKey("jwk", kept.privateKey)).rejects.toThrow();
  });

  it.effect("signs approvals the hosts verify with the key in the header", () =>
    Effect.gen(function* () {
      const key = yield* Effect.promise(() => loadOrCreateDeviceApprovalKey(memoryStore().store));
      const approval = yield* makeFleetApprover(key).sign({
        v: 1,
        id: "op",
        kind: "agent.enable",
        targets: ["alpha"],
        iat: 1,
        body: { driver: "cursor" },
      });
      const [header, payload, signature] = approval.split(".") as [string, string, string];
      const jwk = JSON.parse(Buffer.from(header, "base64url").toString()).jwk;
      expect(
        NodeCrypto.verify(
          "sha256",
          Buffer.from(`${header}.${payload}`),
          {
            key: NodeCrypto.createPublicKey({ key: jwk, format: "jwk" }),
            dsaEncoding: "ieee-p1363",
          },
          Buffer.from(signature, "base64url"),
        ),
      ).toBe(true);
    }),
  );
});
