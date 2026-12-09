import { type FleetUpdateRun } from "@t3tools/client-runtime/fleet";
import { useSyncExternalStore } from "react";

export {
  FLEET_UPDATE_DEADLINE_MS,
  FLEET_UPDATE_DONE_MS,
  FLEET_UPDATE_NO_CHECKOUT,
  fleetUpdateBrief,
  fleetUpdatePhase,
  pickFleetUpdateHost,
  type FleetUpdatePhase,
  type FleetUpdateRun,
} from "@t3tools/client-runtime/fleet";

/** The update this phone started, kept across restarts in SecureStore. */
export interface FleetUpdateStorage {
  readonly getItemAsync: (key: string) => Promise<string | null>;
  readonly setItemAsync: (key: string, value: string) => Promise<void>;
  readonly deleteItemAsync: (key: string) => Promise<void>;
}

const KEY = "robocode.fleet.update";
const secureStore: FleetUpdateStorage = {
  getItemAsync: (key) => import("expo-secure-store").then((store) => store.getItemAsync(key)),
  setItemAsync: (key, value) =>
    import("expo-secure-store").then((store) => store.setItemAsync(key, value)),
  deleteItemAsync: (key) => import("expo-secure-store").then((store) => store.deleteItemAsync(key)),
};
let storage: FleetUpdateStorage = secureStore;
let run: FleetUpdateRun | null = null;
let hydrated = false;
const listeners = new Set<() => void>();

function publish(next: FleetUpdateRun | null) {
  run = next;
  for (const listener of listeners) listener();
}

function decode(raw: string | null): FleetUpdateRun | null {
  if (!raw) return null;
  try {
    const value = JSON.parse(raw) as FleetUpdateRun;
    return typeof value.startedAt === "number" && Array.isArray(value.targets) ? value : null;
  } catch {
    return null;
  }
}

export function rememberFleetUpdate(next: FleetUpdateRun | null): Promise<void> {
  publish(next);
  const saved =
    next === null ? storage.deleteItemAsync(KEY) : storage.setItemAsync(KEY, JSON.stringify(next));
  return saved.catch(() => {
    // Memory still covers this run.
  });
}

export async function hydrateFleetUpdate(from: FleetUpdateStorage = storage): Promise<void> {
  storage = from;
  hydrated = true;
  const saved = decode(await from.getItemAsync(KEY).catch(() => null));
  if (run === null && saved !== null) publish(saved);
}

export function resetFleetUpdateForTest(): void {
  hydrated = false;
  publish(null);
}

const current = () => run;
function subscribe(listener: () => void) {
  if (!hydrated) void hydrateFleetUpdate();
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useFleetUpdateRun(): FleetUpdateRun | null {
  return useSyncExternalStore(subscribe, current, current);
}
