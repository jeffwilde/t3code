import {
  defaultInstanceIdForDriver,
  isManagedDriverAllowed,
  isRegistryMistralVibeConfig,
  PROVIDER_DISPLAY_NAMES,
  providerInstanceConfigEnabledFlag,
  type EnvironmentId,
  type ProviderInstanceConfig,
  type ServerConfig,
  type ServerProvider,
} from "@t3tools/contracts";
import { isApiKeyAuth } from "@t3tools/shared/subscriptionAccounts";
import { mFallback, msg, part, plural, type M } from "gt-i18n";

import { resolveProviderInstanceDisplayName } from "../state/providerInstanceDisplay.ts";
import { compareAgentLabels, compareHostNames } from "./order.ts";

/**
 * Agents grouped as the user thinks of them: one per agent, never per host. Each host's copy is a
 * cell inside the agent, read from the host's own provider snapshot. Phone, desktop and web list
 * the same agents from this.
 */

/** A connected host, as far as grouping its agents needs it. */
export interface AgentHostTarget {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly serverConfig: Pick<ServerConfig, "managedPolicy" | "settings">;
}

export interface AgentHost<T extends AgentHostTarget = AgentHostTarget> {
  readonly environment: T;
  /** The agent itself on this host: its default instance, else the first one listed. */
  readonly provider: ServerProvider;
  /** Further instances on this host: extra accounts, or a separate API key. */
  readonly extras: ReadonlyArray<ServerProvider>;
}

export interface Agent<T extends AgentHostTarget = AgentHostTarget> {
  readonly key: string;
  readonly driver: ServerProvider["driver"];
  readonly label: string;
  readonly iconUrl: string | undefined;
  readonly hosts: ReadonlyArray<AgentHost<T>>;
}

export type AgentStatus =
  | { readonly kind: "signed-in"; readonly hosts: number }
  | { readonly kind: "partly-signed-in"; readonly signedIn: number; readonly hosts: number }
  | { readonly kind: "signed-out" }
  | { readonly kind: "api-key"; readonly hosts: number }
  | { readonly kind: "off" }
  | { readonly kind: "not-installed" };

/** Registry agents differ by instance; every other driver is one agent. */
export const agentKey = (provider: Pick<ServerProvider, "driver" | "instanceId">) =>
  provider.driver === "acpRegistry" ? `acpRegistry:${provider.instanceId}` : provider.driver;

/** Mistral is the dedicated driver; the registry's Mistral Vibe instance is not a second agent. */
function isRegistryMistralVibe(environment: AgentHostTarget, provider: ServerProvider) {
  return (
    provider.driver === "acpRegistry" &&
    isRegistryMistralVibeConfig(
      environment.serverConfig.settings?.providerInstances[provider.instanceId]?.config,
    )
  );
}

export function fleetAgents<T extends AgentHostTarget>(
  targets: ReadonlyArray<T>,
  providersByEnvironment: ReadonlyMap<string, ReadonlyArray<ServerProvider>>,
): ReadonlyArray<Agent<T>> {
  const agents = new Map<string, { driver: ServerProvider["driver"]; hosts: AgentHost<T>[] }>();
  for (const environment of targets) {
    const byKey = new Map<string, ServerProvider[]>();
    for (const provider of providersByEnvironment.get(environment.environmentId) ?? []) {
      if (!isManagedDriverAllowed(environment.serverConfig.managedPolicy, provider.driver))
        continue;
      if (isRegistryMistralVibe(environment, provider)) continue;
      const key = agentKey(provider);
      byKey.set(key, [...(byKey.get(key) ?? []), provider]);
    }
    for (const [key, providers] of byKey) {
      const primary =
        providers.find(
          (provider) => provider.instanceId === defaultInstanceIdForDriver(provider.driver),
        ) ?? providers[0]!;
      const agent = agents.get(key) ?? { driver: primary.driver, hosts: [] };
      agent.hosts.push({
        environment,
        provider: primary,
        extras: providers.filter((provider) => provider !== primary),
      });
      agents.set(key, agent);
    }
  }
  return [...agents]
    .map(([key, agent]) => {
      const first = agent.hosts[0]!.provider;
      return {
        key,
        driver: agent.driver,
        label:
          agent.driver === "acpRegistry"
            ? resolveProviderInstanceDisplayName(first)
            : (PROVIDER_DISPLAY_NAMES[agent.driver] ?? resolveProviderInstanceDisplayName(first)),
        iconUrl: first.iconUrl,
        // Alphabetical, whatever each host reports.
        hosts: [...agent.hosts].sort((left, right) =>
          compareHostNames(left.environment.label, right.environment.label),
        ),
      };
    })
    .sort((left, right) => compareAgentLabels(left.label, right.label));
}

/** One host's copy of an agent, from its live snapshot or, for a host not followed, its record. */
export interface AgentCell {
  readonly installed: boolean;
  readonly enabled: boolean;
  readonly auth: { readonly status: string; readonly type?: string | undefined };
}

/** The agent runs here: installed and turned on. */
export const runsOn = (host: { readonly provider: AgentCell }) =>
  host.provider.installed && host.provider.enabled;

const runs = (cell: AgentCell) => cell.installed && cell.enabled;

/**
 * The one status line an agent's row shows. Hosts that do not run it are not a problem.
 * `elsewhere`: the agent on fleet hosts this client does not follow, from their records.
 */
export function agentStatus(
  agent: Pick<Agent, "hosts">,
  elsewhere: ReadonlyArray<AgentCell> = [],
): AgentStatus {
  const cells = [...agent.hosts.map((host) => host.provider), ...elsewhere];
  const running = cells.filter(runs);
  if (running.length === 0) {
    return cells.some((cell) => cell.installed) ? { kind: "off" } : { kind: "not-installed" };
  }
  const signedIn = running.filter((cell) => cell.auth.status === "authenticated");
  if (signedIn.length === 0) return { kind: "signed-out" };
  if (signedIn.every((cell) => isApiKeyAuth(cell.auth.type))) {
    return { kind: "api-key", hosts: running.length };
  }
  return signedIn.length === running.length
    ? { kind: "signed-in", hosts: running.length }
    : { kind: "partly-signed-in", signedIn: signedIn.length, hosts: running.length };
}

/** Agents to list first, and the ones no host runs ("Not set up"), each in a stable order. */
export function splitAgents<A extends Pick<Agent, "label" | "hosts">>(
  agents: ReadonlyArray<A>,
  elsewhere: (agent: A) => ReadonlyArray<AgentCell> = () => [],
) {
  const byLabel = (left: A, right: A) => compareAgentLabels(left.label, right.label);
  const isSetUp = (agent: A) => agent.hosts.some(runsOn) || elsewhere(agent).some(runs);
  const setUp = agents.filter(isSetUp);
  const notSetUp = agents.filter((agent) => !isSetUp(agent));
  return { setUp: [...setUp].sort(byLabel), notSetUp: [...notSetUp].sort(byLabel) };
}

/** The host's agent has a newer version it can install now. */
export function canUpdateAgent(provider: ServerProvider): boolean {
  const compatibility = provider.compatibilityAdvisory?.latestVersionStatus;
  return (
    provider.installed &&
    provider.availability !== "unavailable" &&
    provider.versionAdvisory?.status === "behind_latest" &&
    provider.versionAdvisory.canUpdate &&
    provider.versionAdvisory.latestVersion !== null &&
    compatibility !== "broken" &&
    compatibility !== "unsupported" &&
    provider.updateState?.status !== "running" &&
    provider.updateState?.status !== "queued"
  );
}

/** Both switches a driver may read: the instance's own, and an `enabled` inside its config. */
export function withAgentEnabled(
  instance: ProviderInstanceConfig,
  enabled: boolean,
): ProviderInstanceConfig {
  const config = instance.config;
  return {
    ...instance,
    enabled,
    ...(providerInstanceConfigEnabledFlag(config) === undefined
      ? {}
      : { config: { ...(config as Record<string, unknown>), enabled } }),
  };
}

/**
 * An agent row's one status line. Only hosts with the agent installed are counted; when that is
 * fewer than the fleet's hosts the line says so ("Signed in on both hosts it's installed on").
 * `fleetHosts`: how many hosts the fleet has, or undefined outside a fleet.
 */
/**
 * The row's status once a share has settled. A host that still has an older token stays
 * "authenticated", so the auth count would say every host is signed in while the share card says
 * some were not. A share that is still running, or that reached every host, keeps the auth line.
 */
export function agentStatusTextAfterShare(
  status: AgentStatus,
  fleetHosts: number | undefined,
  shareHosts: ReadonlyArray<{ readonly phase: string }> | undefined,
  resolve: M = mFallback,
): string {
  if (shareHosts !== undefined && shareHosts.length > 0) {
    const unsettled = shareHosts.some(
      (host) => host.phase === "pending" || host.phase === "running",
    );
    const succeeded = shareHosts.filter((host) => host.phase === "succeeded").length;
    if (!unsettled && succeeded < shareHosts.length) {
      return agentStatusText(
        { kind: "partly-signed-in", signedIn: succeeded, hosts: shareHosts.length },
        shareHosts.length,
        resolve,
      );
    }
  }
  return agentStatusText(status, fleetHosts, resolve);
}

export function agentStatusText(
  status: AgentStatus,
  fleetHosts: number | undefined,
  resolve: M = mFallback,
): string {
  switch (status.kind) {
    case "signed-in": {
      const count = status.hosts;
      if (fleetHosts === undefined || count >= fleetHosts) {
        return count === 1
          ? resolve(msg`Signed in`)
          : resolve(msg`Signed in on all ${{ count }} hosts`);
      }
      return count === 1
        ? resolve(msg`Signed in on the one host it's installed on`)
        : count === 2
          ? resolve(msg`Signed in on both hosts it's installed on`)
          : resolve(msg`Signed in on all ${{ count }} hosts it's installed on`);
    }
    case "partly-signed-in": {
      const { signedIn, hosts: count } = status;
      return fleetHosts === undefined || count >= fleetHosts
        ? resolve(msg`Signed in on ${{ signedIn }} of ${{ count }} hosts`)
        : resolve(msg`Signed in on ${{ signedIn }} of ${{ count }} hosts it's installed on`);
    }
    case "signed-out":
      return resolve(msg`Not signed in on any host`);
    case "api-key":
      return resolve(
        msg`Using an API key · ${plural(
          { count: status.hosts },
          { one: part`1 host`, other: part`${{ count: status.hosts }} hosts` },
        )}`,
      );
    case "off":
      return resolve(msg`Turned off`);
    case "not-installed":
      return resolve(msg`Not installed on any host`);
  }
}
