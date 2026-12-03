// @effect-diagnostics nodeBuiltinImport:off -- Effect's crypto has no ECDSA verification.
/**
 * Owner approvals as hosts read them: a compact ES256 JWS (`typ: t3-fleet-approval+jwt`, the owner
 * device's public key in the header) over one operation's `{ v, id, kind, targets, iat, exp?, body }`.
 * A verified signature says only that the key signed it; whether that key may approve anything here
 * is the host's own check (FleetApprovals).
 */
import * as NodeCrypto from "node:crypto";

import { computeDpopJwkThumbprint, DpopPublicJwk } from "@t3tools/shared/dpop";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

export const FLEET_APPROVAL_TYP = "t3-fleet-approval+jwt";

const MAX_APPROVAL_LENGTH = 16_384;

const ApprovalHeader = Schema.Struct({
  typ: Schema.Literal(FLEET_APPROVAL_TYP),
  alg: Schema.Literal("ES256"),
  jwk: Schema.Struct({ ...DpopPublicJwk.fields, d: Schema.optionalKey(Schema.Never) }),
});

const Identifier = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(128));

export const FleetApprovalPayload = Schema.Struct({
  v: Schema.Literal(1),
  /** The operation id. A host applies one id at most once. */
  id: Identifier,
  kind: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(64)),
  targets: Schema.Array(Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(256))).check(
    Schema.isMinLength(1),
    Schema.isMaxLength(128),
  ),
  /** Seconds since the epoch. */
  iat: Schema.Int,
  exp: Schema.optionalKey(Schema.Int),
  /** The complete change for `kind`; the recipient decodes it with that kind's schema. */
  body: Schema.Record(Schema.String, Schema.Json),
});
export type FleetApprovalPayload = typeof FleetApprovalPayload.Type;

export interface DecodedFleetApproval {
  readonly payload: FleetApprovalPayload;
  readonly jwk: DpopPublicJwk;
  /** RFC 7638 thumbprint of the signing key: the key id `fleet.approvalKey.register` returns. */
  readonly keyId: string;
}

const decodeHeader = Schema.decodeOption(Schema.fromJsonString(ApprovalHeader));
const decodePayload = Schema.decodeOption(Schema.fromJsonString(FleetApprovalPayload));

const fromBase64Url = (segment: string): Option.Option<Buffer> =>
  /^[A-Za-z0-9_-]*$/.test(segment) ? Option.some(Buffer.from(segment, "base64url")) : Option.none();

/** The approval's content when its signature verifies with the key in its own header. */
export function decodeFleetApproval(approval: string): Option.Option<DecodedFleetApproval> {
  if (approval.length > MAX_APPROVAL_LENGTH) return Option.none();
  const parts = approval.split(".");
  if (parts.length !== 3) return Option.none();
  const [headerPart, payloadPart, signaturePart] = parts as [string, string, string];
  const headerBytes = fromBase64Url(headerPart);
  const payloadBytes = fromBase64Url(payloadPart);
  const signature = fromBase64Url(signaturePart);
  if (Option.isNone(headerBytes) || Option.isNone(payloadBytes) || Option.isNone(signature)) {
    return Option.none();
  }
  const header = decodeHeader(headerBytes.value.toString("utf8"));
  const payload = decodePayload(payloadBytes.value.toString("utf8"));
  if (Option.isNone(header) || Option.isNone(payload) || signature.value.length !== 64) {
    return Option.none();
  }
  if (new Set(payload.value.targets).size !== payload.value.targets.length) return Option.none();
  const jwk: DpopPublicJwk = {
    kty: header.value.jwk.kty,
    crv: header.value.jwk.crv,
    x: header.value.jwk.x,
    y: header.value.jwk.y,
  };
  let verified = false;
  try {
    verified = NodeCrypto.verify(
      "sha256",
      Buffer.from(`${headerPart}.${payloadPart}`),
      { key: NodeCrypto.createPublicKey({ key: jwk, format: "jwk" }), dsaEncoding: "ieee-p1363" },
      signature.value,
    );
  } catch {
    verified = false;
  }
  if (!verified) return Option.none();
  return Option.some({ payload: payload.value, jwk, keyId: computeDpopJwkThumbprint(jwk) });
}
