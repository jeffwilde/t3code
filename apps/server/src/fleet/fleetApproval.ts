/**
 * Owner approvals as hosts read them: a compact ES256 JWS (`typ: t3-fleet-approval+jwt`, the owner
 * device's public key in the header) over one operation's `{ v, id, kind, targets, iat, exp?, body }`.
 * A verified signature says only that the key signed it; whether that key may approve anything here
 * is the host's own check (FleetApprovals).
 */
import type { DpopPublicJwk } from "@t3tools/shared/dpop";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { verifyJws } from "./fleetCrypto.ts";

export const FLEET_APPROVAL_TYP = "t3-fleet-approval+jwt";

const MAX_APPROVAL_LENGTH = 16_384;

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

const decodePayload = Schema.decodeUnknownOption(FleetApprovalPayload);

/** The approval's content when its signature verifies with the key in its own header. */
export function decodeFleetApproval(approval: string): Option.Option<DecodedFleetApproval> {
  const verified = verifyJws(approval, FLEET_APPROVAL_TYP, MAX_APPROVAL_LENGTH);
  if (verified === undefined) return Option.none();
  return decodePayload(verified.payload).pipe(
    Option.filter((payload) => new Set(payload.targets).size === payload.targets.length),
    Option.map((payload) => ({ payload, jwk: verified.jwk, keyId: verified.thumbprint })),
  );
}
