import { PROVIDER_DISPLAY_NAMES, type EnvironmentId } from "@t3tools/contracts";
import { msg, mFallback, part, plural } from "gt-i18n";
import type { M } from "gt-i18n";

import { formatConjunctionList } from "../listFormat.ts";
import { fleetAttention, type FleetAttentionItem } from "./attention.ts";
import type { FleetViewModel } from "./index.ts";
import { compareAgentLabels, compareHostNames, sortHostNames } from "./order.ts";

/**
 * Agents > Needs attention, as the redesign has it: at most one fleet update row, always first,
 * then one sign-in row per agent. Nothing here is ordered by state: hosts read alphabetically,
 * agents in one fixed order.
 */

export interface FleetSignInRow {
  readonly key: string;
  readonly agentKey: string;
  readonly agent: string;
  readonly item: FleetAttentionItem;
  /** Hosts that run the agent, signed in or not. */
  readonly total: number;
  /** The hosts that miss the sign-in, alphabetically. */
  readonly missing: ReadonlyArray<{ readonly environmentId: EnvironmentId; readonly name: string }>;
  readonly signedIn: ReadonlyArray<string>;
}

export type SignInCardState =
  | { readonly kind: "none"; readonly total: number }
  | {
      readonly kind: "some";
      readonly total: number;
      readonly signedIn: number;
      readonly missing: ReadonlyArray<string>;
    }
  | { readonly kind: "all"; readonly total: number };

export function signInCardState(input: {
  readonly total: number;
  readonly missing: ReadonlyArray<string>;
}): SignInCardState {
  const missing = sortHostNames(input.missing);
  if (input.total === 0 || missing.length >= input.total)
    return { kind: "none", total: input.total };
  if (missing.length === 0) return { kind: "all", total: input.total };
  return {
    kind: "some",
    total: input.total,
    signedIn: input.total - missing.length,
    missing,
  };
}

/** The card's sentence, verbatim from the spec. */
export function signInCardText(
  state: SignInCardState,
  options: { readonly locale: string },
  resolve: M = mFallback,
): string {
  const count = state.total;
  switch (state.kind) {
    case "none":
      return resolve(
        msg`Not signed in. Sign in once and RoboCode shares it to ${plural(
          { count },
          { one: part`your host`, other: part`all ${{ count }} hosts` },
        )}.`,
      );
    case "all":
      return resolve(
        msg`✓ Signed in on ${plural(
          { count },
          { one: part`your host`, other: part`all ${{ count }} hosts` },
        )}.`,
      );
    case "some": {
      const names = formatConjunctionList(state.missing, options.locale, resolve);
      return state.missing.length === 1
        ? resolve(
            msg`Signed in on ${{ signedIn: state.signedIn }} of ${{ count }} hosts. ${{ host: names }} is missing.`,
          )
        : resolve(
            msg`Signed in on ${{ signedIn: state.signedIn }} of ${{ count }} hosts. ${{ hosts: names }} are missing.`,
          );
    }
  }
}

/**
 * A Needs attention row's one line: "Not signed in on any host" when no host has it; otherwise
 * the card's sentence. "Sign in once and RoboCode shares it…" belongs to the agent page only.
 */
export function signInRowText(
  state: SignInCardState,
  options: { readonly locale: string },
  resolve: M = mFallback,
): string {
  return state.kind === "none"
    ? resolve(msg`Not signed in on any host`)
    : signInCardText(state, options, resolve);
}

/** "Share to mack", or "Share to 2 hosts" when two or more miss it. */
export function shareButtonLabel(missing: ReadonlyArray<string>, resolve: M = mFallback): string {
  if (missing.length === 1) return resolve(msg`Share to ${{ host: missing[0]! }}`);
  const count = missing.length;
  return resolve(msg`Share to ${{ count }} hosts`);
}

export interface AgentVersion {
  readonly agentKey: string;
  readonly agent: string;
  readonly version: string;
  /** The version the fleet runs now, for an update ("0.172.0 → 0.174.0"). */
  readonly from?: string;
}

export interface HostMismatch {
  readonly host: string;
  readonly environmentId: EnvironmentId;
  readonly agent: string;
  readonly version: string;
  readonly fleetVersion: string;
}

export interface FleetUpdateRow {
  /** "updates": a newer version exists. "mismatch": hosts differ, with nothing newer. */
  readonly mode: "updates" | "mismatch";
  /** The newest version of each agent that has one, in agent order. */
  readonly updates: ReadonlyArray<AgentVersion>;
  readonly mismatches: ReadonlyArray<HostMismatch>;
  /** What every host should run once the update lands: each agent's newest or fleet version. */
  readonly targets: ReadonlyArray<AgentVersion>;
  /** Every host that runs an agent, alphabetically. */
  readonly hosts: ReadonlyArray<{ readonly environmentId: EnvironmentId; readonly name: string }>;
}

export function compareVersions(left: string, right: string): number {
  const parts = (value: string) => value.split(/[.+-]/).map((piece) => Number.parseInt(piece, 10));
  const a = parts(left);
  const b = parts(right);
  for (let index = 0; index < Math.max(a.length, b.length); index += 1) {
    const difference = (a[index] || 0) - (b[index] || 0);
    if (difference !== 0) return difference;
  }
  return 0;
}

const agentLabel = (provider: { readonly driver: string; readonly displayName?: string }) =>
  (provider.driver === "acpRegistry" ? provider.displayName : undefined) ??
  PROVIDER_DISPLAY_NAMES[provider.driver as keyof typeof PROVIDER_DISPLAY_NAMES] ??
  provider.displayName ??
  provider.driver;

function mostCommon(values: ReadonlyArray<string>): string | undefined {
  const counts = new Map<string, number>();
  for (const value of values) counts.set(value, (counts.get(value) ?? 0) + 1);
  return [...counts.entries()].sort(
    (left, right) => right[1] - left[1] || compareVersions(right[0], left[0]),
  )[0]?.[0];
}

/** The one update row, or undefined when every host runs the same, newest agents. */
export function fleetUpdateRow(view: FleetViewModel): FleetUpdateRow | undefined {
  const names = new Map(view.hosts.map(({ member }) => [member.environmentId, member.name]));
  const updates: AgentVersion[] = [];
  const mismatches: HostMismatch[] = [];
  const targets: AgentVersion[] = [];
  const hosts = new Map<EnvironmentId, string>();
  const agents = [...view.agents]
    .map((agent) => {
      const first = agent.hosts.find((cell) => cell.provider !== undefined)?.provider;
      return { agent, label: first === undefined ? agent.key : agentLabel(first) };
    })
    .sort((left, right) => compareAgentLabels(left.label, right.label));
  for (const { agent, label } of agents) {
    const cells = agent.hosts.flatMap(({ environmentId, provider }) =>
      provider?.installed === true && provider.enabled && provider.version !== undefined
        ? [{ environmentId, provider, version: provider.version }]
        : [],
    );
    if (cells.length === 0) continue;
    for (const cell of cells)
      hosts.set(cell.environmentId, names.get(cell.environmentId) ?? cell.environmentId);
    const pinned = mostCommon(cells.flatMap((cell) => cell.provider.wantedVersion ?? []));
    const fleetVersion = pinned ?? mostCommon(cells.map((cell) => cell.version))!;
    const latest = cells
      .flatMap((cell) => cell.provider.upstreamLatest ?? [])
      .sort(compareVersions)
      .at(-1);
    const newer =
      latest !== undefined && cells.some((cell) => compareVersions(latest, cell.version) > 0)
        ? latest
        : undefined;
    if (newer !== undefined)
      updates.push({ agentKey: agent.key, agent: label, version: newer, from: fleetVersion });
    targets.push({ agentKey: agent.key, agent: label, version: newer ?? fleetVersion });
    for (const cell of cells) {
      if (cell.version === fleetVersion) continue;
      mismatches.push({
        host: names.get(cell.environmentId) ?? cell.environmentId,
        environmentId: cell.environmentId,
        agent: label,
        version: cell.version,
        fleetVersion,
      });
    }
  }
  if (updates.length === 0 && mismatches.length === 0) return undefined;
  mismatches.sort((left, right) => compareHostNames(left.host, right.host));
  return {
    mode: updates.length > 0 ? "updates" : "mismatch",
    updates,
    mismatches,
    targets,
    hosts: [...hosts]
      .map(([environmentId, name]) => ({ environmentId, name }))
      .sort((left, right) => compareHostNames(left.name, right.name)),
  };
}

/** Hosts already running every target version. */
export function hostsUpToDate(
  view: FleetViewModel,
  targets: ReadonlyArray<AgentVersion>,
): ReadonlySet<EnvironmentId> {
  const done = new Set<EnvironmentId>();
  for (const { member, record } of view.hosts) {
    const providers = (record?.providers ?? []).filter(
      (provider) => provider.installed && provider.enabled,
    );
    if (providers.length === 0) continue;
    const behind = targets.some((target) => {
      const provider = providers.find(
        (entry) =>
          (entry.driver === "acpRegistry" ? `acpRegistry:${entry.instanceId}` : entry.driver) ===
          target.agentKey,
      );
      return provider?.version !== undefined && provider.version !== target.version;
    });
    if (!behind) done.add(member.environmentId);
  }
  return done;
}

/** The row's title and subtitle while it rests, verbatim from the spec. */
export function fleetUpdateText(
  row: FleetUpdateRow,
  resolve: M = mFallback,
): { readonly title: string; readonly subtitle: string } {
  if (row.mode === "updates") {
    return {
      title: resolve(msg`Agent updates available`),
      subtitle: row.updates
        .map((update) =>
          update.from === undefined
            ? `${update.agent} ${update.version}`
            : `${update.agent} ${update.from} → ${update.version}`,
        )
        .join(" · "),
    };
  }
  return {
    title: resolve(msg`Hosts don't match`),
    subtitle: row.mismatches
      .map((mismatch) =>
        resolve(
          msg`${{ host: mismatch.host }} runs ${{ agent: mismatch.agent }} ${{ version: mismatch.version }}. The fleet runs ${{ fleetVersion: mismatch.fleetVersion }}.`,
        ),
      )
      .join(" "),
  };
}

export interface FleetNeedsAttention {
  readonly update: FleetUpdateRow | undefined;
  /** One row per agent that misses a sign-in somewhere, in agent order. */
  readonly signIns: ReadonlyArray<FleetSignInRow>;
}

export function fleetNeedsAttention(view: FleetViewModel): FleetNeedsAttention {
  const signIns = fleetAttention(view)
    .filter((item) => item.problem === "sign-in")
    .flatMap((item): FleetSignInRow[] => {
      const cells = view.agents.find((agent) => agent.key === item.agentKey)?.hosts ?? [];
      // Only a host that has the agent installed and turned on counts, or misses a sign-in.
      const runs = new Set(
        cells
          .filter(({ provider }) => provider?.installed === true && provider.enabled)
          .map(({ environmentId }) => environmentId as string),
      );
      const missing = item.hosts.filter((host) => runs.has(host.environmentId));
      if (missing.length === 0) return [];
      return [
        {
          key: item.key,
          agentKey: item.agentKey,
          agent: item.agent ?? item.agentKey,
          item,
          total: runs.size,
          missing: missing
            .map((host) => ({ environmentId: host.environmentId, name: host.name }))
            .sort((left, right) => compareHostNames(left.name, right.name)),
          signedIn: sortHostNames(item.signedIn),
        },
      ];
    })
    .sort((left, right) => compareAgentLabels(left.agent, right.agent));
  return { update: fleetUpdateRow(view), signIns };
}

/** The badge on Agents: the number of rows Needs attention shows. */
export const needsAttentionCount = (section: FleetNeedsAttention): number =>
  (section.update === undefined ? 0 : 1) + section.signIns.length;
