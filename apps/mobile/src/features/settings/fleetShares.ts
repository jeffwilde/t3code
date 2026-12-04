import type { EnvironmentId } from "@t3tools/contracts";
import { useSyncExternalStore } from "react";

/** The latest sign-in share this phone started for an agent, wherever it was started. */
export interface FleetShare {
  readonly instanceId: string;
  readonly operationId: string;
  /** The host that runs it, and keeps its outcome. */
  readonly via: EnvironmentId;
}

/** Where shares are kept across restarts; SecureStore on the phone. */
export interface FleetShareStorage {
  readonly getItemAsync: (key: string) => Promise<string | null>;
  readonly setItemAsync: (key: string, value: string) => Promise<void>;
}

const KEY = "robocode.fleet.shares";
const MAX_SHARES = 32;

let shares: ReadonlyArray<FleetShare> = [];
// Loaded on first use, so screens that import this module do not load the native store.
const secureStore: FleetShareStorage = {
  getItemAsync: (key) => import("expo-secure-store").then((store) => store.getItemAsync(key)),
  setItemAsync: (key, value) =>
    import("expo-secure-store").then((store) => store.setItemAsync(key, value)),
};
let storage: FleetShareStorage = secureStore;
const listeners = new Set<() => void>();

function publish(next: ReadonlyArray<FleetShare>): void {
  shares = next;
  for (const listener of listeners) listener();
}

function decode(raw: string | null): ReadonlyArray<FleetShare> {
  if (raw === null || raw.length === 0) return [];
  try {
    const value: unknown = JSON.parse(raw);
    if (!Array.isArray(value)) return [];
    return value
      .filter(
        (entry): entry is FleetShare =>
          typeof entry === "object" &&
          entry !== null &&
          typeof entry.instanceId === "string" &&
          typeof entry.operationId === "string" &&
          typeof entry.via === "string",
      )
      .slice(0, MAX_SHARES);
  } catch {
    return [];
  }
}

/**
 * A newer share of an agent's sign-in replaces the one before it. It is saved, so hosts a share
 * left behind are still named after the app restarts; the host that ran it keeps the outcome.
 */
export function rememberFleetShare(share: FleetShare): Promise<void> {
  const next = [share, ...shares.filter((entry) => entry.instanceId !== share.instanceId)].slice(
    0,
    MAX_SHARES,
  );
  publish(next);
  return storage.setItemAsync(KEY, JSON.stringify(next)).catch(() => {
    // Memory still covers this run.
  });
}

/** Reads the shares saved by an earlier run; shares remembered in this run come first. */
export async function hydrateFleetShares(from: FleetShareStorage = storage): Promise<void> {
  storage = from;
  const saved = decode(await from.getItemAsync(KEY).catch(() => null));
  const current = shares;
  publish([
    ...current,
    ...saved.filter((entry) => !current.some((known) => known.instanceId === entry.instanceId)),
  ]);
}

/** Forgets this run's shares (a restart, in tests). */
export function resetFleetSharesForTest(): void {
  publish([]);
}

export function fleetShares(): ReadonlyArray<FleetShare> {
  return shares;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useFleetShares(): ReadonlyArray<FleetShare> {
  return useSyncExternalStore(subscribe, fleetShares, fleetShares);
}
