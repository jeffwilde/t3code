import type { EnvironmentId } from "@t3tools/contracts";

import type { FleetViewModel } from "./index.ts";
import { hostsUpToDate, type AgentVersion } from "./needsAttention.ts";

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

/**
 * Shown when no connected host has the nixfig checkout. It names no host: the phone's current
 * session is not the cause.
 */
export const FLEET_UPDATE_NO_CHECKOUT =
  "No host has the nixfig checkout, so agents can't be updated from here.";

export interface FleetUpdateCandidate {
  readonly environmentId: EnvironmentId;
  /**
   * `linux` stands in for an always-on host. Fleet members have no always-on flag.
   */
  readonly os?: string | undefined;
}

/** Session host, then other Linux hosts, then the rest. Duplicates are dropped. */
export function fleetUpdateCandidateOrder(
  sessionHost: EnvironmentId | null,
  hosts: readonly FleetUpdateCandidate[],
): readonly EnvironmentId[] {
  const others = hosts.filter((host) => host.environmentId !== sessionHost);
  const ordered = [
    ...(sessionHost === null ? [] : [sessionHost]),
    ...others.filter((host) => host.os === "linux").map((host) => host.environmentId),
    ...others.filter((host) => host.os !== "linux").map((host) => host.environmentId),
  ];
  const seen = new Set<string>();
  return ordered.filter((environmentId) => {
    if (seen.has(environmentId)) return false;
    seen.add(environmentId);
    return true;
  });
}

export type FleetUpdatePrepareAnswer = "config-repository" | "scratch" | "failed" | "interrupted";

export type FleetUpdateHostChoice =
  | { readonly kind: "host"; readonly environmentId: EnvironmentId }
  | { readonly kind: "none"; readonly message: typeof FLEET_UPDATE_NO_CHECKOUT }
  | { readonly kind: "interrupted" }
  | { readonly kind: "unreachable" };

/**
 * Prepare on the session host. If that checkout is not the nixfig repository, prepare on each
 * other connected host, Linux hosts first, and use the first `config-repository`.
 */
export async function pickFleetUpdateHost(
  sessionHost: EnvironmentId | null,
  hosts: readonly FleetUpdateCandidate[],
  prepare: (environmentId: EnvironmentId) => Promise<FleetUpdatePrepareAnswer>,
): Promise<FleetUpdateHostChoice> {
  const order = fleetUpdateCandidateOrder(sessionHost, hosts);
  if (order.length === 0) return { kind: "none", message: FLEET_UPDATE_NO_CHECKOUT };
  let answered = false;
  for (const environmentId of order) {
    const answer = await prepare(environmentId);
    if (answer === "interrupted") return { kind: "interrupted" };
    if (answer === "failed") continue;
    answered = true;
    if (answer === "config-repository") return { kind: "host", environmentId };
  }
  return answered
    ? { kind: "none", message: FLEET_UPDATE_NO_CHECKOUT }
    : { kind: "unreachable" };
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
