import {
  hostsUpToDate,
  type AgentVersion,
  type FleetViewModel,
} from "@t3tools/client-runtime/fleet";
import type { EnvironmentId } from "@t3tools/contracts";
import { useSyncExternalStore } from "react";

/**
 * "Update all agents on every host": one agent session on the host that holds the nixfig
 * checkout bumps the pins, builds, verifies and merges; each host's deploy daemon then rolls the
 * new revision out. The phone keeps what it started, so the row can count hosts as they arrive.
 */
export interface FleetUpdateRun {
  readonly startedAt: number;
  /** The versions every host should run once the rollout lands. */
  readonly targets: ReadonlyArray<AgentVersion>;
  /** The hosts that run agents, and the one a retry was for. */
  readonly hosts: ReadonlyArray<EnvironmentId>;
  readonly only?: EnvironmentId;
  readonly sessionHost: EnvironmentId;
}

/** How long a rollout may take before a host that has not arrived counts as failed. */
export const FLEET_UPDATE_DEADLINE_MS = 60 * 60 * 1000;
/** How long "All agents up to date on every host" stays before the row goes. */
export const FLEET_UPDATE_DONE_MS = 5_000;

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

/**
 * The brief the update session starts with. It names the nixfig rules the session must keep:
 * a clean main snapshot, the jeffwilde/ branch prefix, and no Co-Authored-By lines.
 */
export function fleetUpdateBrief(input: {
  readonly targets: ReadonlyArray<AgentVersion>;
  readonly hosts: ReadonlyArray<string>;
  readonly only?: string;
}): string {
  const versions = input.targets.map((target) => `- ${target.agent}: ${target.version}`).join("\n");
  const scope =
    input.only === undefined
      ? `every fleet host (${input.hosts.join(", ")})`
      : `${input.only} (the other hosts already run these versions)`;
  return [
    `Update the coding agents RoboCode runs on ${scope} to these versions:`,
    "",
    versions,
    "",
    "Work in the nixfig checkout on this host. Rules:",
    "- Start from a clean snapshot of main: fetch, then branch from origin/main. Never build on uncommitted or local-only changes.",
    "- Name the branch with the jeffwilde/ prefix and describe the work (for example jeffwilde/agent-pins-update).",
    "- Commits are signed and carry no Co-Authored-By lines.",
    "",
    "Steps:",
    "1. Bump each agent's pinned version (and its hash) in nixfig to the version above. Change nothing else.",
    "2. Build every host's configuration that includes these agents and fix any build failure the bump causes.",
    "3. Verify: each built agent reports the expected version (`<agent> --version`).",
    "4. Merge to main once the builds pass, and push.",
    "5. Do not deploy by hand: each host's fleet deploy daemon rolls out the new main by itself. Watch for each host to report the new versions and say which host, if any, does not get there.",
  ].join("\n");
}

/** Where the update session runs: the host named apex, else the coordinator. */
export function fleetUpdateSessionHost(
  view: FleetViewModel,
  coordinator: EnvironmentId | null,
): EnvironmentId | null {
  return (
    view.hosts.find(({ member }) => member.name === "apex")?.member.environmentId ?? coordinator
  );
}

export type FleetUpdatePhase =
  | { readonly kind: "rest" }
  | {
      readonly kind: "running";
      readonly done: number;
      readonly total: number;
      readonly next: string;
    }
  | { readonly kind: "done" }
  | { readonly kind: "failed"; readonly hosts: ReadonlyArray<{ id: EnvironmentId; name: string }> };

/** Where a started update stands, from the hosts' own versions. */
export function fleetUpdatePhase(
  view: FleetViewModel,
  run: FleetUpdateRun | null,
  now: number,
): FleetUpdatePhase {
  if (run === null) return { kind: "rest" };
  const names = new Map(view.hosts.map(({ member }) => [member.environmentId, member.name]));
  const done = hostsUpToDate(view, run.targets);
  const hosts = run.only === undefined ? run.hosts : [run.only];
  const pending = hosts
    .filter((host) => !done.has(host))
    .map((id) => ({ id, name: names.get(id) ?? id }))
    .sort((left, right) => left.name.localeCompare(right.name));
  if (pending.length === 0) return { kind: "done" };
  if (now - run.startedAt > FLEET_UPDATE_DEADLINE_MS) return { kind: "failed", hosts: pending };
  return {
    kind: "running",
    done: run.hosts.filter((host) => done.has(host)).length,
    total: run.hosts.length,
    next: pending[0]!.name,
  };
}
