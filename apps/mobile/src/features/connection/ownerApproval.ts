import type {
  EnvironmentId,
  FleetOperationRequest,
  FleetOperationResponse,
  OwnerProof,
} from "@t3tools/contracts";

/**
 * What the owner approves: one request or one ask-first answer (the waiting operation's request),
 * for exactly these hosts, through the coordinator that runs it.
 */
export type OwnerApprovalSubject =
  | {
      readonly type: "start";
      readonly coordinator: EnvironmentId;
      readonly request: FleetOperationRequest;
      readonly targets: ReadonlyArray<EnvironmentId>;
    }
  | {
      readonly type: "respond";
      readonly coordinator: EnvironmentId;
      readonly operationId: string;
      readonly request: FleetOperationRequest;
      readonly interactionId: string;
      readonly response: FleetOperationResponse;
      readonly targets: ReadonlyArray<EnvironmentId>;
    };

/** Signs with this device's owner key. The platform key store lives behind it. */
export type OwnerApprovalSigner = (subject: OwnerApprovalSubject) => Promise<OwnerProof>;

let signer: OwnerApprovalSigner | null = null;

export function provideOwnerApprovalSigner(next: OwnerApprovalSigner | null): void {
  signer = next;
}

export function ownerApprovalAvailable(): boolean {
  return signer !== null;
}

/** Null when this device holds no owner key, or the user dismissed the key store's prompt. */
export async function ownerApproval(subject: OwnerApprovalSubject): Promise<OwnerProof | null> {
  const result = await ownerApprovalOrReason(subject);
  return "proof" in result ? result.proof : null;
}

/**
 * The approval, or why there is none: `no-key` when this device cannot approve at all, otherwise
 * what failed while preparing it (a host the change needs did not answer, or said no).
 */
export async function ownerApprovalOrReason(
  subject: OwnerApprovalSubject,
): Promise<{ readonly proof: OwnerProof } | { readonly reason: "no-key" | string }> {
  if (signer === null) return { reason: "no-key" };
  try {
    return { proof: await signer(subject) };
  } catch (error) {
    return {
      reason: error instanceof Error && error.message.length > 0 ? error.message : "no-key",
    };
  }
}
