import { resolveProviderInstanceDisplayName } from "@t3tools/client-runtime/state/provider-instance-display";
import {
  defaultInstanceIdForDriver,
  isManagedDriverAllowed,
  PROVIDER_DISPLAY_NAMES,
  type ServerProvider,
} from "@t3tools/contracts";
import { isApiKeyAuth } from "@t3tools/shared/subscriptionAccounts";

import type { SettingsTarget } from "./settings-environment-filter";

/**
 * Agents grouped as the user thinks of them: one per agent, never per host. Each host's copy is a
 * cell inside the agent, read from the host's own provider snapshot.
 */

export interface AgentHost {
  readonly environment: SettingsTarget;
  /** The agent itself on this host: its default instance, else the first one listed. */
  readonly provider: ServerProvider;
  /** Further instances on this host: extra accounts, or a separate API key. */
  readonly extras: ReadonlyArray<ServerProvider>;
}

export interface Agent {
  readonly key: string;
  readonly driver: ServerProvider["driver"];
  readonly label: string;
  readonly iconUrl: string | undefined;
  readonly hosts: ReadonlyArray<AgentHost>;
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
function isRegistryMistralVibe(environment: SettingsTarget, provider: ServerProvider) {
  if (provider.driver !== "acpRegistry") return false;
  const config = environment.serverConfig.settings?.providerInstances[provider.instanceId]?.config;
  return (
    typeof config === "object" &&
    config !== null &&
    (config as { agentId?: unknown }).agentId === "mistral-vibe"
  );
}

/** Retired drivers only label old threads; they are no agent to set up. */
const RETIRED_DRIVERS: ReadonlySet<string> = new Set(["grok"]);

export function fleetAgents(
  targets: ReadonlyArray<SettingsTarget>,
  providersByEnvironment: ReadonlyMap<string, ReadonlyArray<ServerProvider>>,
): ReadonlyArray<Agent> {
  const agents = new Map<string, { driver: ServerProvider["driver"]; hosts: AgentHost[] }>();
  for (const environment of targets) {
    const byKey = new Map<string, ServerProvider[]>();
    for (const provider of providersByEnvironment.get(environment.environmentId) ?? []) {
      if (RETIRED_DRIVERS.has(provider.driver)) continue;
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
  return [...agents].map(([key, agent]) => {
    const first = agent.hosts[0]!.provider;
    return {
      key,
      driver: agent.driver,
      label:
        agent.driver === "acpRegistry"
          ? resolveProviderInstanceDisplayName(first)
          : (PROVIDER_DISPLAY_NAMES[agent.driver] ?? resolveProviderInstanceDisplayName(first)),
      iconUrl: first.iconUrl,
      hosts: agent.hosts,
    };
  });
}

/** The agent runs here: installed and turned on. */
export const runsOn = (host: AgentHost) => host.provider.installed && host.provider.enabled;

/** The one status line an agent's row shows. Hosts that do not run it are not a problem. */
export function agentStatus(agent: Pick<Agent, "hosts">): AgentStatus {
  const running = agent.hosts.filter(runsOn);
  if (running.length === 0) {
    return agent.hosts.some((host) => host.provider.installed)
      ? { kind: "off" }
      : { kind: "not-installed" };
  }
  const signedIn = running.filter((host) => host.provider.auth.status === "authenticated");
  if (signedIn.length === 0) return { kind: "signed-out" };
  if (signedIn.every((host) => isApiKeyAuth(host.provider.auth.type))) {
    return { kind: "api-key", hosts: running.length };
  }
  return signedIn.length === running.length
    ? { kind: "signed-in", hosts: running.length }
    : { kind: "partly-signed-in", signedIn: signedIn.length, hosts: running.length };
}

/** Agents to list first, and the ones no host runs ("Not set up"), each in a stable order. */
export function splitAgents(agents: ReadonlyArray<Agent>) {
  const byLabel = (left: Agent, right: Agent) => left.label.localeCompare(right.label);
  const setUp = agents.filter((agent) => agent.hosts.some(runsOn));
  const notSetUp = agents.filter((agent) => !agent.hosts.some(runsOn));
  return { setUp: [...setUp].sort(byLabel), notSetUp: [...notSetUp].sort(byLabel) };
}
