import {
  PROVIDER_DISPLAY_NAMES,
  type EnvironmentId,
  type ProviderDriverKind,
  type ProviderInstanceId,
  type RepairDescriptor,
} from "@t3tools/contracts";

import { fleetAgentKey, type FleetViewModel } from "./index.ts";

/**
 * "Needs attention": one item per agent and problem, never per host. The hosts are listed inside
 * the item, and the raw repair facts stay behind a Details disclosure.
 */

export type FleetAttentionProblem = "sign-in" | "missing" | "version" | "compat";

export interface FleetAttentionHost {
  readonly environmentId: EnvironmentId;
  readonly name: string;
  readonly version: string | undefined;
  readonly descriptor: RepairDescriptor;
}

export interface FleetAttentionItem {
  readonly key: string;
  /** The agent's `fleetAgentKey`: what its screen is opened by. */
  readonly agentKey: string;
  readonly driver: ProviderDriverKind;
  /** The instance the fleet actions address: the one the most affected hosts run. */
  readonly instanceId: ProviderInstanceId | undefined;
  /** Its name; absent for an agent nothing names, which the copy calls "An agent". */
  readonly agent: string | undefined;
  readonly problem: FleetAttentionProblem;
  /** The hosts with the problem, in fleet order. */
  readonly hosts: ReadonlyArray<FleetAttentionHost>;
  /** For a sign-in: the hosts where the agent is already signed in, by name and by id. */
  readonly signedIn: ReadonlyArray<string>;
  readonly signedInIds: ReadonlyArray<EnvironmentId>;
  /** The newest version any affected host reports, for updates. */
  readonly latest: string | undefined;
  /** Every host that runs the agent has the problem. */
  readonly onEveryHost: boolean;
}

const PROBLEM_OF: Partial<Record<RepairDescriptor["kind"], FleetAttentionProblem>> = {
  "provider.auth": "sign-in",
  "provider.missing": "missing",
  "provider.version": "version",
  "provider.compat": "compat",
};
const ORDER: ReadonlyArray<FleetAttentionProblem> = ["sign-in", "missing", "version", "compat"];

// A registry agent is named by its instance; every other agent by its driver.
const agentName = (provider: {
  readonly driver: ProviderDriverKind;
  readonly displayName?: string;
}) =>
  (provider.driver === "acpRegistry" ? provider.displayName : undefined) ??
  PROVIDER_DISPLAY_NAMES[provider.driver] ??
  provider.displayName;

function mostCommon<T>(values: ReadonlyArray<T>): T | undefined {
  const counts = new Map<T, number>();
  for (const value of values) counts.set(value, (counts.get(value) ?? 0) + 1);
  return [...counts.entries()].sort((left, right) => right[1] - left[1])[0]?.[0];
}

/** The sign-in fields a host's copy of an agent reports, live or from its record. */
export interface HostSignInFields {
  readonly installed: boolean;
  readonly enabled: boolean;
  readonly auth: { readonly status: "authenticated" | "unauthenticated" | "unknown" };
}

export type HostSignIn = "signed-in" | "needs-sign-in" | "unknown" | "off" | "not-installed";

/**
 * One host's sign-in, the way every screen says it. A host that cannot tell ("unknown") needs a
 * sign-in when another host signs the same agent in, since the agent clearly takes one.
 */
export function hostSignIn(
  provider: HostSignInFields,
  agentHosts: ReadonlyArray<HostSignInFields | undefined>,
): HostSignIn {
  if (!provider.installed) return "not-installed";
  if (!provider.enabled) return "off";
  if (provider.auth.status === "authenticated") return "signed-in";
  if (provider.auth.status === "unauthenticated") return "needs-sign-in";
  return agentHosts.some(
    (other) =>
      other !== undefined &&
      other.installed &&
      other.enabled &&
      other.auth.status === "authenticated",
  )
    ? "needs-sign-in"
    : "unknown";
}

/** Groups every host's agent repairs by (agent, problem). Sign-ins first, then installs, then updates. */
export function fleetAttention(view: FleetViewModel): ReadonlyArray<FleetAttentionItem> {
  const items = new Map<string, FleetAttentionItem & { hosts: FleetAttentionHost[] }>();
  for (const { member, record } of view.hosts) {
    for (const provider of record?.providers ?? []) {
      for (const descriptor of provider.repair ?? []) {
        const problem = PROBLEM_OF[descriptor.kind];
        if (problem === undefined) continue;
        const driver = descriptor.subject.driver ?? provider.driver;
        const agentKey = fleetAgentKey(provider);
        const key = `${agentKey}:${problem}`;
        const host = {
          environmentId: member.environmentId,
          name: member.name,
          // A missing agent has no version; its `installed` fact says "false".
          version:
            problem === "missing" ? undefined : (descriptor.facts.installed ?? provider.version),
          descriptor: {
            ...descriptor,
            subject: { ...descriptor.subject, environmentId: member.environmentId },
          },
        };
        const existing = items.get(key);
        if (existing) {
          // One host can report the same problem twice (the auth slot and the repair list).
          if (!existing.hosts.some((entry) => entry.environmentId === host.environmentId)) {
            existing.hosts.push(host);
          }
          continue;
        }
        items.set(key, {
          key,
          agentKey,
          driver,
          instanceId: undefined,
          agent: agentName(provider),
          problem,
          hosts: [host],
          signedIn: [],
          signedInIds: [],
          latest: undefined,
          onEveryHost: false,
        });
      }
    }
  }
  // A host that needs a sign-in is listed even when it raised no repair, so this list and the
  // agent's page (hostSignIn) never disagree about a host.
  const names = new Map(view.hosts.map(({ member }) => [member.environmentId, member.name]));
  for (const agent of view.agents) {
    const providers = agent.hosts.map((cell) => cell.provider);
    for (const { environmentId, provider } of agent.hosts) {
      if (provider === undefined || hostSignIn(provider, providers) !== "needs-sign-in") continue;
      const key = `${agent.key}:sign-in`;
      const host: FleetAttentionHost = {
        environmentId,
        name: names.get(environmentId) ?? environmentId,
        version: provider.version,
        descriptor: {
          kind: "provider.auth",
          subject: { driver: provider.driver, instanceId: provider.instanceId, environmentId },
          facts: {},
          actions: ["sign-in"],
        },
      };
      const existing = items.get(key);
      if (existing) {
        if (!existing.hosts.some((entry) => entry.environmentId === environmentId)) {
          existing.hosts.push(host);
        }
        continue;
      }
      items.set(key, {
        key,
        agentKey: agent.key,
        driver: provider.driver,
        instanceId: undefined,
        agent: agentName(provider),
        problem: "sign-in",
        hosts: [host],
        signedIn: [],
        signedInIds: [],
        latest: undefined,
        onEveryHost: false,
      });
    }
  }
  const fleetOrder = view.hosts.map(({ member }) => member.environmentId as string);
  return [...items.values()]
    .map((item) => {
      item.hosts.sort(
        (left, right) =>
          fleetOrder.indexOf(left.environmentId) - fleetOrder.indexOf(right.environmentId),
      );
      const cells = view.agents.find((agent) => agent.key === item.agentKey)?.hosts ?? [];
      const affected = new Set(item.hosts.map((host) => host.environmentId));
      const signedIn = cells.filter(
        ({ environmentId, provider }) =>
          !affected.has(environmentId) &&
          provider?.installed === true &&
          provider.enabled &&
          provider.auth.status === "authenticated",
      );
      const latests = item.hosts.flatMap((host) => {
        const latest =
          host.descriptor.facts.latest ??
          cells.find((cell) => cell.environmentId === host.environmentId)?.provider?.upstreamLatest;
        return latest === undefined ? [] : [latest];
      });
      return {
        ...item,
        instanceId: mostCommon(
          item.hosts.flatMap((host) =>
            host.descriptor.subject.instanceId === undefined
              ? []
              : [host.descriptor.subject.instanceId],
          ),
        ),
        signedInIds: signedIn.map(({ environmentId }) => environmentId),
        signedIn: signedIn.map(({ environmentId }) => names.get(environmentId) ?? environmentId),
        latest: [...latests].sort(compareVersions).at(-1),
        onEveryHost: cells
          .filter(({ provider }) => provider?.installed && provider.enabled)
          .every(({ environmentId }) => affected.has(environmentId)),
      };
    })
    .sort((left, right) => ORDER.indexOf(left.problem) - ORDER.indexOf(right.problem));
}

function compareVersions(left: string, right: string): number {
  const parts = (value: string) => value.split(/[.+-]/).map((piece) => Number.parseInt(piece, 10));
  const a = parts(left);
  const b = parts(right);
  for (let index = 0; index < Math.max(a.length, b.length); index += 1) {
    const difference = (a[index] || 0) - (b[index] || 0);
    if (difference !== 0) return difference;
  }
  return 0;
}
