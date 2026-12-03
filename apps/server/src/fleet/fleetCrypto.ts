// @effect-diagnostics nodeBuiltinImport:off -- Effect's crypto has no ECDSA, ECDH, HKDF or AES-GCM.
/**
 * Host-to-host cryptography for fleet links (trust design 3.1, 7.2, 7.8): compact ES256 JWS checked
 * against an expected `typ`, request proofs signed with a host's signing key, secrets sealed to a
 * recipient's pinned sealing key, and credential fingerprints. P-256 throughout.
 */
import * as NodeCrypto from "node:crypto";

import { computeDpopJwkThumbprint, type DpopPublicJwk } from "@t3tools/shared/dpop";

export const FLEET_REQUEST_TYP = "t3-fleet-request+jwt";
export const FLEET_SEALED_TYP = "t3-fleet-sealed+jwt";
const MAX_REQUEST_SKEW_SECONDS = 300;

/** A host key pair; the private half lives only in the host's secret store. */
export interface HostKeyPair {
  readonly publicJwk: DpopPublicJwk;
  readonly privateKeyPem: string;
}

const publicJwkOf = (key: NodeCrypto.KeyObject): DpopPublicJwk => {
  const jwk = key.export({ format: "jwk" });
  return { kty: "EC", crv: "P-256", x: String(jwk.x), y: String(jwk.y) };
};

export function publicJwkFromPrivateKey(privateKeyPem: string): DpopPublicJwk {
  return publicJwkOf(NodeCrypto.createPublicKey(NodeCrypto.createPrivateKey(privateKeyPem)));
}

export function generateHostKeyPair(): HostKeyPair {
  const { publicKey, privateKey } = NodeCrypto.generateKeyPairSync("ec", { namedCurve: "P-256" });
  return {
    publicJwk: publicJwkOf(publicKey),
    privateKeyPem: privateKey.export({ format: "pem", type: "pkcs8" }).toString(),
  };
}

const base64Url = (value: Uint8Array | string) => Buffer.from(value).toString("base64url");
const fromBase64Url = (value: string) => Buffer.from(value, "base64url");

export function signJws(
  typ: string,
  key: HostKeyPair,
  payload: Readonly<Record<string, unknown>>,
): string {
  const header = base64Url(JSON.stringify({ typ, alg: "ES256", jwk: key.publicJwk }));
  const body = base64Url(JSON.stringify(payload));
  const signature = NodeCrypto.sign("sha256", Buffer.from(`${header}.${body}`), {
    key: key.privateKeyPem,
    dsaEncoding: "ieee-p1363",
  });
  return `${header}.${body}.${base64Url(signature)}`;
}

export interface VerifiedJws {
  readonly payload: Readonly<Record<string, unknown>>;
  readonly jwk: DpopPublicJwk;
  readonly thumbprint: string;
}

function parseObject(segment: string): Readonly<Record<string, unknown>> | undefined {
  if (!/^[A-Za-z0-9_-]+$/.test(segment)) return undefined;
  try {
    const value: unknown = JSON.parse(fromBase64Url(segment).toString("utf8"));
    return value !== null && typeof value === "object" && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The payload when the JWS has exactly the expected `typ` and its signature verifies with the P-256
 * key in its own header. Who that key belongs to is the caller's check.
 */
export function verifyJws(token: string, typ: string, maxLength = 65_536): VerifiedJws | undefined {
  if (token.length > maxLength) return undefined;
  const parts = token.split(".");
  if (parts.length !== 3) return undefined;
  const [headerPart, payloadPart, signaturePart] = parts as [string, string, string];
  const header = parseObject(headerPart);
  const payload = parseObject(payloadPart);
  const jwk = header?.jwk as Readonly<Record<string, unknown>> | undefined;
  if (
    header === undefined ||
    payload === undefined ||
    header.typ !== typ ||
    header.alg !== "ES256" ||
    jwk === undefined ||
    jwk === null ||
    typeof jwk !== "object" ||
    jwk.kty !== "EC" ||
    jwk.crv !== "P-256" ||
    typeof jwk.x !== "string" ||
    typeof jwk.y !== "string" ||
    jwk.d !== undefined ||
    !/^[A-Za-z0-9_-]+$/.test(signaturePart)
  ) {
    return undefined;
  }
  const publicJwk: DpopPublicJwk = { kty: "EC", crv: "P-256", x: jwk.x, y: jwk.y };
  const signature = fromBase64Url(signaturePart);
  if (signature.length !== 64) return undefined;
  try {
    const verified = NodeCrypto.verify(
      "sha256",
      Buffer.from(`${headerPart}.${payloadPart}`),
      {
        key: NodeCrypto.createPublicKey({ key: publicJwk, format: "jwk" }),
        dsaEncoding: "ieee-p1363",
      },
      signature,
    );
    return verified
      ? { payload, jwk: publicJwk, thumbprint: computeDpopJwkThumbprint(publicJwk) }
      : undefined;
  } catch {
    return undefined;
  }
}

export function bodyDigest(body: Uint8Array | string): string {
  return base64Url(NodeCrypto.createHash("sha256").update(body).digest());
}

/** The `t3-fleet-proof` header for one request from `iss` to `aud`. */
export function signFleetRequest(input: {
  readonly key: HostKeyPair;
  readonly iss: string;
  readonly aud: string;
  readonly htm: string;
  readonly htu: string;
  readonly body: Uint8Array | string;
  readonly nowSeconds: number;
}): string {
  return signJws(FLEET_REQUEST_TYP, input.key, {
    iss: input.iss,
    aud: input.aud,
    htm: input.htm.toUpperCase(),
    htu: input.htu,
    iat: input.nowSeconds,
    bdh: bodyDigest(input.body),
  });
}

export type FleetRequestRefusal =
  | "malformed"
  | "unpinned"
  | "wrong-audience"
  | "wrong-target"
  | "stale"
  | "body-mismatch";

/** The calling member, when its proof verifies against the signing key this host pinned for it. */
export function verifyFleetRequest(input: {
  readonly proof: string;
  readonly self: string;
  readonly pinnedSigningThumbprint: (environmentId: string) => string | undefined;
  readonly htm: string;
  readonly htu: string;
  readonly body: Uint8Array | string;
  readonly nowSeconds: number;
}):
  | { readonly ok: true; readonly iss: string }
  | { readonly ok: false; readonly reason: FleetRequestRefusal } {
  const verified = verifyJws(input.proof, FLEET_REQUEST_TYP, 16_384);
  if (verified === undefined) return { ok: false, reason: "malformed" };
  const { payload } = verified;
  if (typeof payload.iss !== "string" || typeof payload.iat !== "number") {
    return { ok: false, reason: "malformed" };
  }
  const pinned = input.pinnedSigningThumbprint(payload.iss);
  if (pinned === undefined || pinned !== verified.thumbprint) {
    return { ok: false, reason: "unpinned" };
  }
  if (payload.aud !== input.self) return { ok: false, reason: "wrong-audience" };
  if (payload.htm !== input.htm.toUpperCase() || payload.htu !== input.htu) {
    return { ok: false, reason: "wrong-target" };
  }
  if (Math.abs(input.nowSeconds - payload.iat) > MAX_REQUEST_SKEW_SECONDS) {
    return { ok: false, reason: "stale" };
  }
  if (payload.bdh !== bodyDigest(input.body)) return { ok: false, reason: "body-mismatch" };
  return { ok: true, iss: payload.iss };
}

/** Bound into the ciphertext, so an envelope cannot be replayed to another host or purpose. */
export interface SealedAssociatedData {
  readonly v: 1;
  readonly from: string;
  readonly to: string;
  readonly purpose: "credential" | "broker-token";
  readonly credentialId: string;
  readonly fingerprint?: string;
  readonly operationId?: string;
  /** A renewed key: the fingerprints it succeeds, oldest first (trust design 7.4 step 5). */
  readonly lineage?: ReadonlyArray<string>;
}

const CONTENT_KEY_INFO = Buffer.from("t3-fleet-sealed/v1");

const contentKey = (shared: Buffer, salt: Buffer) =>
  Buffer.from(NodeCrypto.hkdfSync("sha256", shared, salt, CONTENT_KEY_INFO, 32));

/** ECDH-ES to the recipient's pinned sealing key, AES-256-GCM, signed with the sender's host key. */
export function sealForHost(input: {
  readonly senderSigningKey: HostKeyPair;
  readonly recipientSealingKey: DpopPublicJwk;
  readonly associatedData: SealedAssociatedData;
  readonly plaintext: Uint8Array;
}): string {
  const ephemeral = NodeCrypto.generateKeyPairSync("ec", { namedCurve: "P-256" });
  const shared = NodeCrypto.diffieHellman({
    privateKey: ephemeral.privateKey,
    publicKey: NodeCrypto.createPublicKey({ key: input.recipientSealingKey, format: "jwk" }),
  });
  const epk = publicJwkOf(ephemeral.publicKey);
  const ad = Buffer.from(JSON.stringify(input.associatedData));
  const iv = NodeCrypto.randomBytes(12);
  const cipher = NodeCrypto.createCipheriv(
    "aes-256-gcm",
    contentKey(shared, NodeCrypto.createHash("sha256").update(ad).digest()),
    iv,
  );
  cipher.setAAD(ad);
  const ciphertext = Buffer.concat([cipher.update(input.plaintext), cipher.final()]);
  return signJws(FLEET_SEALED_TYP, input.senderSigningKey, {
    ad: base64Url(ad),
    epk,
    iv: base64Url(iv),
    ct: base64Url(ciphertext),
    tag: base64Url(cipher.getAuthTag()),
  });
}

export type OpenRefusal = "malformed" | "unpinned-sender" | "wrong-recipient" | "undecryptable";

/** The plaintext, when the sender is the pinned one, the envelope is for this host, and it decrypts. */
export function openSealed(input: {
  readonly envelope: string;
  readonly self: string;
  readonly pinnedSigningThumbprint: (environmentId: string) => string | undefined;
  readonly recipientSealingKey: HostKeyPair;
}):
  | {
      readonly ok: true;
      readonly associatedData: SealedAssociatedData;
      readonly plaintext: Buffer;
    }
  | { readonly ok: false; readonly reason: OpenRefusal } {
  const verified = verifyJws(input.envelope, FLEET_SEALED_TYP);
  if (verified === undefined) return { ok: false, reason: "malformed" };
  const { payload } = verified;
  if (
    typeof payload.ad !== "string" ||
    typeof payload.iv !== "string" ||
    typeof payload.ct !== "string" ||
    typeof payload.tag !== "string"
  ) {
    return { ok: false, reason: "malformed" };
  }
  const adBytes = fromBase64Url(payload.ad);
  let associatedData: SealedAssociatedData;
  try {
    associatedData = JSON.parse(adBytes.toString("utf8")) as SealedAssociatedData;
  } catch {
    return { ok: false, reason: "malformed" };
  }
  if (typeof associatedData?.from !== "string" || typeof associatedData.to !== "string") {
    return { ok: false, reason: "malformed" };
  }
  const pinned = input.pinnedSigningThumbprint(associatedData.from);
  if (pinned === undefined || pinned !== verified.thumbprint) {
    return { ok: false, reason: "unpinned-sender" };
  }
  if (associatedData.to !== input.self) return { ok: false, reason: "wrong-recipient" };
  try {
    const epk = payload.epk as Readonly<Record<string, unknown>>;
    const shared = NodeCrypto.diffieHellman({
      privateKey: NodeCrypto.createPrivateKey(input.recipientSealingKey.privateKeyPem),
      publicKey: NodeCrypto.createPublicKey({
        key: { kty: "EC", crv: "P-256", x: String(epk.x), y: String(epk.y) },
        format: "jwk",
      }),
    });
    const decipher = NodeCrypto.createDecipheriv(
      "aes-256-gcm",
      contentKey(shared, NodeCrypto.createHash("sha256").update(adBytes).digest()),
      fromBase64Url(payload.iv),
    );
    decipher.setAAD(adBytes);
    decipher.setAuthTag(fromBase64Url(payload.tag));
    const plaintext = Buffer.concat([decipher.update(fromBase64Url(payload.ct)), decipher.final()]);
    return { ok: true, associatedData, plaintext };
  } catch {
    return { ok: false, reason: "undecryptable" };
  }
}

const BASE32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

function base32(bytes: Uint8Array): string {
  let bits = 0;
  let value = 0;
  let output = "";
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      output += BASE32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) output += BASE32[(value << (5 - bits)) & 31];
  return output;
}

/** Trust design 7.8: of the trimmed secret, never a prefix of it; the UI shows the first 8. */
export function credentialFingerprint(methodId: string, secret: string): string {
  const digest = NodeCrypto.createHash("sha256")
    .update("t3-fleet-credential/v1")
    .update(Buffer.from([0]))
    .update(methodId)
    .update(Buffer.from([0]))
    .update(secret.trim())
    .digest();
  return base32(digest).slice(0, 20);
}
