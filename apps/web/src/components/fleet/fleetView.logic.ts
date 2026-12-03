import type { FleetViewModel } from "@t3tools/client-runtime/fleet";
import type {
  EnvironmentId,
  FleetHostProvider,
  ProviderAuthMethod,
  ProviderDriverKind,
  ProviderInstanceId,
  RepairDescriptor,
} from "@t3tools/contracts";

export type AgentCellStatus = "ready" | "signed-out" | "checking" | "off" | "missing";

export interface AgentCell {
  readonly environmentId: EnvironmentId;
  readonly status: AgentCellStatus;
  readonly version: string | undefined;
  readonly shared: boolean;
}

export interface AgentRow {
  readonly driver: ProviderDriverKind;
  /** The instance the fleet actions address: the one the most hosts run. */
  readonly instanceId: ProviderInstanceId | undefined;
  readonly cells: ReadonlyArray<AgentCell>;
  /** Some host does not run it, or runs it switched off. */
  readonly canEnable: boolean;
  readonly needsSignIn: boolean;
  readonly repairs: ReadonlyArray<RepairDescriptor>;
}

function cellStatus(provider: FleetHostProvider | undefined): AgentCellStatus {
  if (provider === undefined || !provider.installed) return "missing";
  if (!provider.enabled) return "off";
  switch (provider.auth.status) {
    case "authenticated":
      return "ready";
    case "unauthenticated":
      return "signed-out";
    case "unknown":
      return "checking";
  }
}

function commonInstance(
  hosts: FleetViewModel["agents"][number]["hosts"],
): ProviderInstanceId | undefined {
  const counts = new Map<ProviderInstanceId, number>();
  for (const { provider } of hosts) {
    if (provider !== undefined) {
      counts.set(provider.instanceId, (counts.get(provider.instanceId) ?? 0) + 1);
    }
  }
  return [...counts.entries()].toSorted((left, right) => right[1] - left[1])[0]?.[0];
}

export function agentRows(view: FleetViewModel): ReadonlyArray<AgentRow> {
  return view.agents.map((agent) => {
    const cells = agent.hosts.map(({ environmentId, provider }) => ({
      environmentId,
      status: cellStatus(provider),
      version: provider?.version,
      shared:
        provider?.auth.scope === "fleet-replicable" || provider?.auth.scope === "fleet-brokered",
    }));
    return {
      driver: agent.driver,
      instanceId: commonInstance(agent.hosts),
      cells,
      canEnable: cells.some((cell) => cell.status === "missing" || cell.status === "off"),
      needsSignIn: cells.some((cell) => cell.status === "signed-out"),
      repairs: agent.hosts.flatMap(({ provider }) =>
        (provider?.repair ?? []).filter((repair) => repair.actions.includes("fix-with-agent")),
      ),
    };
  });
}

/**
 * A sign-in the fleet can share runs once on the coordinator and reaches every host; anything
 * else is signed in host by host.
 */
export function sharedSignInMethod(
  methods: ReadonlyArray<ProviderAuthMethod> | undefined,
): ProviderAuthMethod | undefined {
  const shared = (methods ?? []).filter(
    (method) =>
      method.credentialScope === "fleet-replicable" || method.credentialScope === "fleet-brokered",
  );
  return shared.find((method) => method.preferred === true) ?? shared[0];
}
