export interface FleetAttachReport {
  readonly phase: "idle" | "attaching" | "saved" | "failed";
  readonly paired: number;
  readonly pending: number;
  readonly saved: number;
  readonly offline: readonly string[];
}

const idleReport: FleetAttachReport = {
  phase: "idle",
  paired: 0,
  pending: 0,
  saved: 0,
  offline: [],
};
let report: FleetAttachReport = idleReport;
let kick: (() => void) | null = null;
let cancel: (() => void) | null = null;
const listeners = new Set<(next: FleetAttachReport) => void>();

/** The attach coordinator registers this while it is mounted. */
export function registerFleetAttachKick(next: (() => void) | null): void {
  kick = next;
}

export { fleetSignInGeneration, noteFleetSignIn } from "@t3tools/shared/fleetAttach";

/** Ask the mounted coordinator to attach again, for example after sign-in. */
export function requestFleetAttach(): void {
  kick?.();
}

/** The coordinator registers this so sign-out can drop an in-flight pair. */
export function registerFleetAttachCancel(next: (() => void) | null): void {
  cancel = next;
}

/** Stop the current attach run before it writes another pairing. */
export function cancelFleetAttach(): void {
  cancel?.();
}

export function fleetAttachReport(): FleetAttachReport {
  return report;
}

export function publishFleetAttach(next: FleetAttachReport): void {
  report = next;
  for (const listener of listeners) listener(next);
}

export function subscribeFleetAttach(listener: (next: FleetAttachReport) => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
