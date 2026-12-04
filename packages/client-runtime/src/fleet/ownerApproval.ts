/**
 * The owner's approval as every client makes it: one device P-256 key that never leaves the
 * device, bound to each host's session with `fleet.approvalKey.register`, signing a compact ES256
 * JWS (`typ: t3-fleet-approval+jwt`, the public key in its header) over exactly one change and the
 * hosts it is for. The platforms differ only in where the key lives (`FleetDeviceKey`).
 */
import {
  FleetError,
  type EnvironmentId,
  type FleetApprovalKeyRegisterInput,
  type FleetOperationRequest,
  type OwnerProof,
} from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Base64Url from "effect/encoding/Base64Url";

import type { FleetRpc } from "./index.ts";
import type { FleetApprovalStatement, FleetApprover } from "./joinAttachedHosts.ts";

export const FLEET_APPROVAL_TYP = "t3-fleet-approval+jwt";

/** How long an approval stays valid: long enough to reach every host, short enough not to linger. */
const APPROVAL_LIFETIME_SECONDS = 10 * 60;

/** A device key kept by the platform: its public half and a raw ES256 signer. */
export interface FleetDeviceKey {
  readonly jwk: {
    readonly kty: "EC";
    readonly crv: "P-256";
    readonly x: string;
    readonly y: string;
  };
  /** ES256 over `input`, as the 64-byte `r‖s` pair JWS uses. */
  readonly signBytes: (input: Uint8Array) => Promise<Uint8Array>;
}

const signFailed = () =>
  new FleetError({ reason: "failed", detail: "This device could not sign the approval." });

/** The JWS signing input: the header naming the public key, then the statement. */
function signingInput(jwk: FleetDeviceKey["jwk"], statement: FleetApprovalStatement): string {
  const header = { typ: FLEET_APPROVAL_TYP, alg: "ES256", jwk };
  return `${Base64Url.encode(JSON.stringify(header))}.${Base64Url.encode(JSON.stringify(statement))}`;
}

/** The approver of a device key: every statement becomes a compact JWS the hosts verify. */
export function makeFleetApprover(key: FleetDeviceKey): FleetApprover {
  const jwk = { kty: key.jwk.kty, crv: key.jwk.crv, x: key.jwk.x, y: key.jwk.y };
  return {
    jwk: jwk as FleetApprovalKeyRegisterInput["jwk"],
    sign: (statement) =>
      Effect.tryPromise({
        try: async () => {
          const input = signingInput(jwk, statement);
          const signature = await key.signBytes(new TextEncoder().encode(input));
          if (signature.length !== 64) throw new Error("Not a raw ES256 signature.");
          return `${input}.${Base64Url.encode(signature)}`;
        },
        catch: signFailed,
      }),
  };
}

export function newApprovalId(): string {
  const bytes = globalThis.crypto.getRandomValues(new Uint8Array(16));
  return `fleet-${Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("")}`;
}

/**
 * The change a host applies, as the approval states it: the request without its `kind` (the
 * statement carries that). A credential replacement names the local key it replaces, or, for a
 * shared sign-in, covers whatever older key a host holds for the same agent.
 */
export function approvalBody(request: FleetOperationRequest): Record<string, unknown> {
  const { kind: _kind, ...body } = request;
  if (request.kind !== "credential.propagate") return body;
  const { replace, replacesFingerprint, ...grant } = body as Record<string, unknown>;
  if (replace !== true) return grant;
  return typeof replacesFingerprint === "string"
    ? { ...grant, replacesLocal: { fingerprint: replacesFingerprint } }
    : { ...grant, replacesAnyLocal: true };
}

export function approvalStatement(input: {
  readonly request: FleetOperationRequest;
  readonly targets: ReadonlyArray<EnvironmentId>;
  readonly iat: number;
  readonly id?: string;
}): FleetApprovalStatement {
  return {
    v: 1,
    id: input.id ?? newApprovalId(),
    kind: input.request.kind,
    targets: [...new Set(input.targets)],
    iat: input.iat,
    exp: input.iat + APPROVAL_LIFETIME_SECONDS,
    body: approvalBody(input.request),
  };
}

/**
 * A shared sign-in as hosts take it: the coordinator's own credential, with how its host says it
 * may be shared. The UI names only the instance and method; the rest comes from the coordinator.
 */
const completeGrant = Effect.fn("OwnerApproval.completeGrant")(function* (
  rpc: Pick<FleetRpc, "hostRecord">,
  coordinator: EnvironmentId,
  request: Extract<FleetOperationRequest, { kind: "credential.propagate" }>,
) {
  if (request.credentialId !== undefined && request.mode !== undefined) return request;
  const record = yield* rpc.hostRecord(coordinator, {});
  const provider = record.providers.find((entry) => entry.instanceId === request.instanceId);
  const mode = request.mode ?? provider?.auth.scope;
  if (provider?.auth.status !== "authenticated" || mode === undefined) {
    return yield* new FleetError({
      reason: "invalid",
      detail: "Sign in on this host first; then its sign-in can be shared.",
    });
  }
  const fingerprint = request.fingerprint ?? provider.auth.keyFingerprint;
  return {
    ...request,
    credentialId: request.credentialId ?? `${request.instanceId}-${newApprovalId()}`.slice(0, 128),
    mode,
    ...(fingerprint === undefined ? {} : { fingerprint }),
    ...(mode === "fleet-brokered" && request.custodian === undefined
      ? { custodian: coordinator }
      : {}),
  } satisfies FleetOperationRequest;
});

export type OwnerApprove = (
  request: FleetOperationRequest,
  hosts: ReadonlyArray<EnvironmentId> | undefined,
  /** Approving a change a host is waiting on: the approval carries that operation's id. */
  operationId?: string,
  /** The host that runs the change and holds the sign-in it shares; the coordinator by default. */
  via?: EnvironmentId,
) => Effect.Effect<OwnerProof, FleetError>;

/**
 * Approves exactly `request` for `hosts` (absent: every member the coordinator lists). Each target
 * first binds this device's key to its session, since a host trusts only keys its own live
 * sessions registered; a target this client cannot reach refuses the change on its own.
 */
export function makeOwnerApprove(options: {
  readonly rpc: Pick<FleetRpc, "members" | "hostRecord" | "registerApprovalKey">;
  readonly approver: Effect.Effect<FleetApprover, FleetError>;
  readonly coordinator: () => EnvironmentId | null;
}): OwnerApprove {
  const { rpc } = options;
  return Effect.fn("OwnerApproval.approve")(function* (request, hosts, operationId, via) {
    const coordinator = via ?? options.coordinator();
    if (coordinator === null) {
      return yield* new FleetError({ reason: "unavailable", detail: "No host is connected." });
    }
    const approver = yield* options.approver;
    const targets =
      hosts ?? (yield* rpc.members(coordinator)).members.map((member) => member.environmentId);
    if (targets.length === 0) {
      return yield* new FleetError({ reason: "invalid", detail: "The fleet has no hosts yet." });
    }
    yield* Effect.forEach(
      [...new Set([coordinator, ...targets])],
      (target) => Effect.ignore(rpc.registerApprovalKey(target, { jwk: approver.jwk })),
      { concurrency: "unbounded", discard: true },
    );
    const approved =
      request.kind === "credential.propagate"
        ? yield* completeGrant(rpc, coordinator, request)
        : request;
    const iat = Math.floor((yield* Clock.currentTimeMillis) / 1_000);
    const approval = yield* approver.sign(
      approvalStatement({
        request: approved,
        targets,
        iat,
        ...(operationId === undefined ? {} : { id: operationId }),
      }),
    );
    return { approval } satisfies OwnerProof;
  });
}
