import type {
  EnvironmentId,
  FleetMember,
  FleetOperation,
  FleetOperationHost,
  FleetOperationHostReason,
  FleetOperationInteraction,
} from "@t3tools/contracts";

export type HostRowStatus =
  | "signed-in"
  | "done"
  | "waiting"
  | "receiving"
  | "signing-in"
  | "working"
  | "needs-sign-in"
  | "needs-approval"
  | "needs-you"
  | "failed"
  | "skipped";

export interface OperationHostRow {
  readonly environmentId: EnvironmentId;
  readonly name: string;
  readonly status: HostRowStatus;
  readonly detail: string | undefined;
  readonly reason: FleetOperationHostReason | undefined;
  readonly interaction: FleetOperationInteraction | undefined;
}

const SIGN_IN_KINDS = new Set<FleetOperation["kind"]>([
  "signin.walkthrough",
  "credential.propagate",
  "credential.rotate",
]);
const RECEIVING_KINDS = new Set<FleetOperation["kind"]>([
  "credential.propagate",
  "credential.rotate",
]);

function rowStatus(kind: FleetOperation["kind"], host: FleetOperationHost): HostRowStatus {
  switch (host.phase) {
    case "succeeded":
      return SIGN_IN_KINDS.has(kind) ? "signed-in" : "done";
    case "pending":
      return RECEIVING_KINDS.has(kind) ? "receiving" : "waiting";
    case "running":
      return RECEIVING_KINDS.has(kind)
        ? "receiving"
        : kind === "signin.walkthrough"
          ? "signing-in"
          : "working";
    case "needs-user":
      return host.interaction?.type === "sign-in"
        ? "needs-sign-in"
        : host.interaction?.type === "approval"
          ? "needs-approval"
          : "needs-you";
    case "failed":
      return "failed";
    case "skipped":
      return "skipped";
  }
}

/** One row per host the operation targets, in fleet order; hosts no longer listed go last. */
export function operationHostRows(
  operation: FleetOperation,
  members: ReadonlyArray<FleetMember>,
): ReadonlyArray<OperationHostRow> {
  const names = new Map(members.map((member) => [member.environmentId, member.name]));
  const order = new Map(members.map((member, index) => [member.environmentId, index]));
  return (Object.entries(operation.hosts) as Array<[EnvironmentId, FleetOperationHost]>)
    .map(([environmentId, host]) => ({
      environmentId,
      name: names.get(environmentId) ?? environmentId,
      status: rowStatus(operation.kind, host),
      detail: host.detail,
      reason: host.reason,
      interaction: host.interaction,
    }))
    .toSorted(
      (left, right) =>
        (order.get(left.environmentId) ?? Number.MAX_SAFE_INTEGER) -
        (order.get(right.environmentId) ?? Number.MAX_SAFE_INTEGER),
    );
}

/** The hosts an ask-first card names: the interaction's own list, else every host in the operation. */
export function approvalHosts(
  operation: FleetOperation,
  interaction: Extract<FleetOperationInteraction, { type: "approval" }>,
): ReadonlyArray<EnvironmentId> {
  return interaction.hosts ?? (Object.keys(operation.hosts) as Array<EnvironmentId>);
}
