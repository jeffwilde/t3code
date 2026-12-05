import type { FleetUpdateRun } from "@t3tools/client-runtime/fleet";
import { useSyncExternalStore } from "react";

/** The fleet update this browser started, kept across reloads so the row can count hosts. */
const KEY = "robocode.fleet.update";
let run: FleetUpdateRun | null | undefined;
const listeners = new Set<() => void>();

function read(): FleetUpdateRun | null {
  if (run !== undefined) return run;
  try {
    const raw = globalThis.localStorage?.getItem(KEY);
    const value = raw ? (JSON.parse(raw) as FleetUpdateRun) : null;
    run =
      value !== null && typeof value.startedAt === "number" && Array.isArray(value.targets)
        ? value
        : null;
  } catch {
    run = null;
  }
  return run;
}

export function rememberFleetUpdate(next: FleetUpdateRun | null): void {
  run = next;
  try {
    if (next === null) globalThis.localStorage?.removeItem(KEY);
    else globalThis.localStorage?.setItem(KEY, JSON.stringify(next));
  } catch {
    // Memory still covers this page.
  }
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useFleetUpdateRun(): FleetUpdateRun | null {
  return useSyncExternalStore(subscribe, read, read);
}
