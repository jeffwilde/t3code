/**
 * How one operation's host steps add up to the operation's phase. A skipped host neither
 * succeeds nor fails the operation; a host still waiting keeps it running.
 */
import type { FleetOperationHostPhase, FleetOperationPhase } from "@t3tools/contracts";

type HostPhase = FleetOperationHostPhase;
type OperationPhase = FleetOperationPhase;

const WAITING: ReadonlySet<HostPhase> = new Set(["pending", "running", "needs-user"]);

export function aggregateOperationPhase(
  phases: ReadonlyArray<HostPhase>,
  cancelled: boolean,
): OperationPhase {
  if (cancelled) return "cancelled";
  if (phases.some((phase) => WAITING.has(phase))) return "running";
  const succeeded = phases.filter((phase) => phase === "succeeded").length;
  const failed = phases.filter((phase) => phase === "failed").length;
  if (failed === 0) return "succeeded";
  if (succeeded === 0) return "failed";
  return "partial";
}

export function isTerminalOperationPhase(phase: OperationPhase): boolean {
  return phase !== "running";
}
