/**
 * The owner's client makes the hosts it is attached to a fleet, with no step of the user's: it
 * reads each host's address and keys from that host itself and signs one `host.add` naming them
 * all (trust design 4.2), so every host pins every other and they reach each other over fleet
 * links. Hosts that do not answer are left for the next attach; a host they already pin stays.
 */
import type {
  EnvironmentId,
  FleetApprovalKeyRegisterInput,
  FleetApprovalKeyRegisterResult,
  FleetError,
  FleetHostIdentity,
  FleetHostRecord,
  FleetHostRecordInput,
  FleetMembersResult,
  FleetOperation,
  FleetOperationStartInput,
} from "@t3tools/contracts";
import { computeDpopJwkThumbprint, type DpopPublicJwk } from "@t3tools/shared/dpop";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

/** The calls joining needs; any `FleetRpc` has them. */
export type FleetJoinRpc = {
  readonly members: (environmentId: EnvironmentId) => Effect.Effect<FleetMembersResult, FleetError>;
  readonly hostRecord: (
    environmentId: EnvironmentId,
    input: FleetHostRecordInput,
  ) => Effect.Effect<FleetHostRecord, FleetError>;
  readonly startOperation: (
    environmentId: EnvironmentId,
    input: FleetOperationStartInput,
  ) => Effect.Effect<FleetOperation, FleetError>;
  readonly registerApprovalKey: (
    environmentId: EnvironmentId,
    input: FleetApprovalKeyRegisterInput,
  ) => Effect.Effect<FleetApprovalKeyRegisterResult, FleetError>;
};

/** The statement an owner approval signs: `{ v, id, kind, targets, iat, exp?, body }`. */
export interface FleetApprovalStatement {
  readonly v: 1;
  readonly id: string;
  readonly kind: string;
  readonly targets: ReadonlyArray<string>;
  readonly iat: number;
  readonly exp?: number;
  readonly body: Record<string, unknown>;
}

/** This device's owner approval key: its public half and a signer for statements. */
export interface FleetApprover {
  readonly jwk: FleetApprovalKeyRegisterInput["jwk"];
  /** A compact ES256 JWS, `typ: "t3-fleet-approval+jwt"`, the public `jwk` in its header. */
  readonly sign: (statement: FleetApprovalStatement) => Effect.Effect<string, FleetError>;
}

/**
 * A host this client is attached to, at the origin the other hosts reach it by (its fleet address,
 * never a loopback one). Hosts that already pin one another by the same keys are left as they are.
 */
export interface AttachedHost {
  readonly environmentId: EnvironmentId;
  readonly origin: string;
}

const APPROVAL_LIFETIME_SECONDS = 10 * 60;

function operationId(): string {
  const bytes = globalThis.crypto.getRandomValues(new Uint8Array(16));
  return `fleet-join-${Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("")}`;
}

/**
 * Vouches every attached host to every other. Returns the started `host.add` operation, or
 * `undefined` when fewer than two hosts answered or they already pin one another.
 */
export const joinAttachedHosts = Effect.fn("FleetMembership.joinAttachedHosts")(function* (input: {
  readonly rpc: FleetJoinRpc;
  readonly hosts: ReadonlyArray<AttachedHost>;
  readonly approver: FleetApprover;
}) {
  const { rpc, approver } = input;
  const unique = [...new Map(input.hosts.map((host) => [host.environmentId, host])).values()];
  const read = yield* Effect.forEach(
    unique,
    (host) =>
      Effect.gen(function* () {
        // Each host must know this device's key before it accepts the approval.
        yield* rpc.registerApprovalKey(host.environmentId, { jwk: approver.jwk });
        const record = yield* rpc.hostRecord(host.environmentId, {});
        if (record.environmentId !== host.environmentId || record.hostKeys === undefined) {
          return Option.none();
        }
        const pinned = (yield* rpc.members(host.environmentId)).members;
        const identity: FleetHostIdentity = {
          environmentId: host.environmentId,
          name: record.name,
          origin: host.origin,
          signing: record.hostKeys.signing,
          sealing: record.hostKeys.sealing,
        };
        return Option.some({ identity, pinned });
      }).pipe(Effect.orElseSucceed(() => Option.none())),
    { concurrency: "unbounded" },
  );
  const ready = read.flatMap((entry) => Option.toArray(entry));
  if (ready.length < 2) return undefined;

  const identities = ready.map((entry) => entry.identity);
  const fingerprints = new Map(
    identities.map((identity) => [
      identity.environmentId,
      computeDpopJwkThumbprint(identity.signing as DpopPublicJwk),
    ]),
  );
  const mutual = ready.every((entry) =>
    identities.every((identity) =>
      entry.pinned.some(
        (member) =>
          member.environmentId === identity.environmentId &&
          member.hostKeyFingerprint === fingerprints.get(identity.environmentId),
      ),
    ),
  );
  if (mutual) return undefined;

  const targets = identities.map((identity) => identity.environmentId);
  const body = { hosts: identities, newHost: { members: identities, grants: [] } };
  const iat = Math.floor((yield* Clock.currentTimeMillis) / 1_000);
  const approval = yield* approver.sign({
    v: 1,
    id: operationId(),
    kind: "host.add",
    targets,
    iat,
    exp: iat + APPROVAL_LIFETIME_SECONDS,
    body,
  });
  const operation: FleetOperation = yield* rpc.startOperation(targets[0]!, {
    request: { kind: "host.add", ...body },
    hosts: targets,
    proof: { approval },
  });
  return operation;
});
