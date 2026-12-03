import { useSyncExternalStore } from "react";

/**
 * Where one fleet host stands for this client: already connected, being attached, attached and
 * waiting for its session, unreachable, or refused by the pairing service.
 */
export type FleetHostAttachState = "connected" | "attaching" | "waiting" | "offline" | "failed";

export interface FleetHostAttach {
  readonly environmentId: string;
  readonly origin: string;
  readonly label: string;
  readonly state: FleetHostAttachState;
}

export interface FleetAttachReport {
  /** `idle` until there is an account; `done` once every host is connected. */
  readonly phase: "idle" | "attaching" | "done" | "failed";
  /** Where the host list came from: the directory, or the pin when the directory could not be read. */
  readonly source: "feed" | "pin" | null;
  readonly hosts: readonly FleetHostAttach[];
}

export const IDLE_FLEET_ATTACH: FleetAttachReport = { phase: "idle", source: null, hosts: [] };

let report: FleetAttachReport = IDLE_FLEET_ATTACH;
let kick: (() => void) | null = null;
let cancel: (() => void) | null = null;
const listeners = new Set<() => void>();

/** The attach coordinator registers this while it is mounted. */
export function registerFleetAttachKick(next: (() => void) | null): void {
  kick = next;
}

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
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useFleetAttachReport(): FleetAttachReport {
  return useSyncExternalStore(subscribe, fleetAttachReport, fleetAttachReport);
}
