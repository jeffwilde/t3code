import { assert, it } from "@effect/vitest";
import { computeDpopJwkThumbprint, verifyDpopProof } from "@t3tools/shared/dpop";

import {
  credentialFingerprint,
  FLEET_REQUEST_TYP,
  generateHostKeyPair,
  openSealed,
  sealForHost,
  signFleetRequest,
  signJws,
  verifyFleetRequest,
} from "./fleetCrypto.ts";

const alpha = { signing: generateHostKeyPair(), sealing: generateHostKeyPair() };
const beta = { signing: generateHostKeyPair(), sealing: generateHostKeyPair() };
const pins = new Map([
  ["host-alpha", computeDpopJwkThumbprint(alpha.signing.publicJwk)],
  ["host-beta", computeDpopJwkThumbprint(beta.signing.publicJwk)],
]);
const pinned = (environmentId: string) => pins.get(environmentId);
const htu = "https://beta.fleet.test/api/fleet/operation/deliver";

it("accepts a member's request only as signed, for this host, now, with this body", () => {
  const body = JSON.stringify({ approval: "x" });
  const proof = signFleetRequest({
    key: alpha.signing,
    iss: "host-alpha",
    aud: "host-beta",
    htm: "post",
    htu,
    body,
    nowSeconds: 1_000,
  });
  const check = (overrides: Partial<Parameters<typeof verifyFleetRequest>[0]> = {}) =>
    verifyFleetRequest({
      proof,
      self: "host-beta",
      pinnedSigningThumbprint: pinned,
      htm: "POST",
      htu,
      body,
      nowSeconds: 1_100,
      ...overrides,
    });
  assert.deepStrictEqual(check(), { ok: true, iss: "host-alpha" });
  assert.deepStrictEqual(check({ self: "host-gamma" }), { ok: false, reason: "wrong-audience" });
  assert.deepStrictEqual(check({ htu: `${htu}x` }), { ok: false, reason: "wrong-target" });
  assert.deepStrictEqual(check({ nowSeconds: 1_400 }), { ok: false, reason: "stale" });
  assert.deepStrictEqual(check({ body: `${body} ` }), { ok: false, reason: "body-mismatch" });
  assert.deepStrictEqual(check({ pinnedSigningThumbprint: () => undefined }), {
    ok: false,
    reason: "unpinned",
  });
  const impostor = signFleetRequest({
    key: generateHostKeyPair(),
    iss: "host-alpha",
    aud: "host-beta",
    htm: "POST",
    htu,
    body,
    nowSeconds: 1_000,
  });
  assert.deepStrictEqual(check({ proof: impostor }), { ok: false, reason: "unpinned" });
});

it("never takes a DPoP proof as a fleet proof, nor a fleet proof as DPoP", () => {
  const dpopShaped = signJws("dpop+jwt", alpha.signing, {
    iss: "host-alpha",
    aud: "host-beta",
    htm: "POST",
    htu,
    iat: 1_000,
    jti: "proof-1",
  });
  assert.deepStrictEqual(
    verifyFleetRequest({
      proof: dpopShaped,
      self: "host-beta",
      pinnedSigningThumbprint: pinned,
      htm: "POST",
      htu,
      body: "",
      nowSeconds: 1_000,
    }),
    { ok: false, reason: "malformed" },
  );
  const fleetProof = signJws(FLEET_REQUEST_TYP, alpha.signing, {
    htm: "POST",
    htu,
    iat: 1_000,
    jti: "proof-1",
  });
  const asDpop = verifyDpopProof({
    proof: fleetProof,
    method: "POST",
    url: htu,
    nowEpochSeconds: 1_000,
  });
  assert.isFalse(asDpop.ok);
});

it("opens a sealed credential only on the named recipient from the pinned sender", () => {
  const associatedData = {
    v: 1 as const,
    from: "host-alpha",
    to: "host-beta",
    purpose: "credential" as const,
    credentialId: "cred-1",
    fingerprint: "FP",
  };
  const envelope = sealForHost({
    senderSigningKey: alpha.signing,
    recipientSealingKey: beta.sealing.publicJwk,
    associatedData,
    plaintext: Buffer.from("sk-test-value"),
  });
  const opened = openSealed({
    envelope,
    self: "host-beta",
    pinnedSigningThumbprint: pinned,
    recipientSealingKey: beta.sealing,
  });
  assert.isTrue(opened.ok);
  if (opened.ok) {
    assert.strictEqual(opened.plaintext.toString(), "sk-test-value");
    assert.deepStrictEqual(opened.associatedData, associatedData);
  }
  assert.notInclude(envelope, "sk-test-value");
  assert.deepStrictEqual(
    openSealed({
      envelope,
      self: "host-gamma",
      pinnedSigningThumbprint: pinned,
      recipientSealingKey: beta.sealing,
    }),
    { ok: false, reason: "wrong-recipient" },
  );
  assert.deepStrictEqual(
    openSealed({
      envelope,
      self: "host-beta",
      pinnedSigningThumbprint: () => undefined,
      recipientSealingKey: beta.sealing,
    }),
    { ok: false, reason: "unpinned-sender" },
  );
  assert.deepStrictEqual(
    openSealed({
      envelope,
      self: "host-beta",
      pinnedSigningThumbprint: pinned,
      recipientSealingKey: generateHostKeyPair(),
    }),
    { ok: false, reason: "undecryptable" },
  );
});

it("fingerprints the trimmed secret per method, never as its prefix", () => {
  const fingerprint = credentialFingerprint("env:EXAMPLE_API_KEY", "sk-test-value");
  assert.strictEqual(fingerprint.length, 20);
  assert.strictEqual(credentialFingerprint("env:EXAMPLE_API_KEY", "sk-test-value\n"), fingerprint);
  assert.notStrictEqual(credentialFingerprint("env:OTHER_KEY", "sk-test-value"), fingerprint);
  assert.isFalse("sk-test-value".toUpperCase().startsWith(fingerprint.slice(0, 4)));
});
