import {
  joinAttachedHosts,
  makeFleetApprover,
  makeOwnerApprove,
  makeRuntimeFleetRpc,
  type AttachedHost,
  type FleetApprover,
  type FleetDeviceKey,
  type FleetRpc,
} from "@t3tools/client-runtime/fleet";
import { EnvironmentId, FleetError } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Base64Url from "effect/encoding/Base64Url";
import { requireOptionalNativeModule } from "expo";
import { Platform } from "react-native";

import { connectionAtomRuntime } from "../../connection/runtime";
import { appAtomRegistry } from "../../state/atom-registry";
import { serverEnvironment } from "../../state/server";
import type { FleetHostAttach } from "./fleetAttachKick";
import { provideOwnerApprovalSigner, type OwnerApprovalSigner } from "./ownerApproval";

/** The Android Keystore key behind this phone's owner approvals (T3FleetApprovalKey.kt). */
export interface NativeFleetApprovalKey {
  /** The 65-byte uncompressed P-256 public point; the key is made on first use. */
  fleetApprovalPublicKey(): Promise<Uint8Array>;
  /** ES256 over the signing input, as the raw 64-byte `r‖s` pair. */
  signFleetApproval(signingInput: Uint8Array): Promise<Uint8Array>;
}

function nativeKey(): NativeFleetApprovalKey | null {
  // iOS has no keystore-backed approval key yet: the phone then approves nothing.
  if (Platform.OS !== "android") return null;
  const module = requireOptionalNativeModule<Partial<NativeFleetApprovalKey>>("T3NativeControls");
  return typeof module?.fleetApprovalPublicKey === "function" &&
    typeof module.signFleetApproval === "function"
    ? (module as NativeFleetApprovalKey)
    : null;
}

/** The device key, as the shared approver signs with it. The private half stays in the keystore. */
export async function keystoreDeviceKey(native: NativeFleetApprovalKey): Promise<FleetDeviceKey> {
  const point = await native.fleetApprovalPublicKey();
  if (point.length !== 65 || point[0] !== 0x04) {
    throw new Error("The approval key is not an uncompressed P-256 point.");
  }
  return {
    jwk: {
      kty: "EC",
      crv: "P-256",
      x: Base64Url.encode(point.slice(1, 33)),
      y: Base64Url.encode(point.slice(33, 65)),
    },
    signBytes: (input) => native.signFleetApproval(input),
  };
}

let approverPromise: Promise<FleetApprover> | null = null;

const approver = (native: NativeFleetApprovalKey): Effect.Effect<FleetApprover, FleetError> =>
  Effect.tryPromise({
    try: () => {
      approverPromise ??= keystoreDeviceKey(native).then(makeFleetApprover);
      void approverPromise.catch(() => {
        approverPromise = null;
      });
      return approverPromise;
    },
    catch: () =>
      new FleetError({ reason: "failed", detail: "This phone cannot make an approval key." }),
  });

let rpc: FleetRpc | null = null;

/** The fleet RPCs of the hosts this phone holds sessions to, over its own connections. */
export function phoneFleetRpc(): FleetRpc {
  rpc ??= makeRuntimeFleetRpc({
    registry: appAtomRegistry,
    runtime: connectionAtomRuntime,
    providers: serverEnvironment.providersValueAtom,
  });
  return rpc;
}

/** Signs each approval with the keystore key, after binding it to every target's session. */
export function makeKeystoreSigner(
  native: NativeFleetApprovalKey,
  fleetRpc: Pick<FleetRpc, "members" | "hostRecord" | "registerApprovalKey">,
): OwnerApprovalSigner {
  return (subject) =>
    Effect.runPromise(
      makeOwnerApprove({
        rpc: fleetRpc,
        approver: approver(native),
        coordinator: () => subject.coordinator,
      })(
        subject.request,
        subject.targets,
        subject.type === "respond" ? subject.operationId : undefined,
      ),
    );
}

/** Lets fleet screens approve with this phone's keystore key. False where there is none. */
export function installPhoneOwnerApproval(): boolean {
  const native = nativeKey();
  provideOwnerApprovalSigner(native === null ? null : makeKeystoreSigner(native, phoneFleetRpc()));
  return native !== null;
}

/** The hosts an attach run connected, at the directory's fleet origins. */
export function attachedHostsToJoin(
  hosts: ReadonlyArray<Pick<FleetHostAttach, "environmentId" | "origin" | "state">>,
): ReadonlyArray<AttachedHost> {
  return hosts
    .filter((host) => host.state === "connected")
    .map((host) => ({
      environmentId: EnvironmentId.make(host.environmentId),
      origin: host.origin,
    }));
}

/**
 * Vouches the hosts this phone attached to each other, at their fleet origins, so they pin each
 * other and reach each other the same way. Registers this phone's key with each on the way.
 * True once the join started or the hosts already pin each other (or there is nothing to join).
 */
export async function joinPhoneAttachedHosts(hosts: ReadonlyArray<AttachedHost>): Promise<boolean> {
  const native = nativeKey();
  if (native === null || hosts.length === 0) return true;
  return Effect.runPromise(
    Effect.flatMap(approver(native), (signer) =>
      joinAttachedHosts({ rpc: phoneFleetRpc(), hosts, approver: signer }),
    ).pipe(
      Effect.as(true),
      Effect.orElseSucceed(() => false),
    ),
  );
}
