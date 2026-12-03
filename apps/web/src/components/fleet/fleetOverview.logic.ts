import type { EnvironmentId, ServerProvider } from "@t3tools/contracts";

export type OverviewStatus = "ready" | "signed-out" | "checking" | "off" | "missing";

export interface OverviewAgent {
  readonly key: string;
  readonly label: string;
  readonly hosts: ReadonlyArray<{
    readonly environmentId: EnvironmentId;
    readonly status: OverviewStatus;
  }>;
}

function statusOf(provider: ServerProvider | undefined): OverviewStatus {
  if (provider === undefined || !provider.installed) return "missing";
  if (!provider.enabled) return "off";
  return provider.auth.status === "authenticated"
    ? "ready"
    : provider.auth.status === "unauthenticated"
      ? "signed-out"
      : "checking";
}

/**
 * Agents across the hosts this client is connected to, from each host's own provider list: works
 * with any server, before the hosts speak the fleet protocol. Agents keep the order hosts list them.
 */
export function overviewAgents(
  hosts: ReadonlyArray<EnvironmentId>,
  providersByHost: ReadonlyMap<EnvironmentId, ReadonlyArray<ServerProvider>>,
): ReadonlyArray<OverviewAgent> {
  const labels = new Map<string, string>();
  for (const host of hosts) {
    for (const provider of providersByHost.get(host) ?? []) {
      if (!labels.has(provider.instanceId)) {
        labels.set(provider.instanceId, provider.displayName ?? provider.instanceId);
      }
    }
  }
  return [...labels].map(([key, label]) => ({
    key,
    label,
    hosts: hosts.map((environmentId) => ({
      environmentId,
      status: statusOf(
        providersByHost.get(environmentId)?.find((provider) => provider.instanceId === key),
      ),
    })),
  }));
}
