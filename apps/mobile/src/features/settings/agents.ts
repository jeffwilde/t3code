import {
  agentKey,
  agentStatus,
  fleetAgents as groupAgents,
  runsOn,
  splitAgents,
  type Agent as RuntimeAgent,
  type AgentHost as RuntimeAgentHost,
  type AgentStatus,
} from "@t3tools/client-runtime/fleet";
import type { ServerProvider } from "@t3tools/contracts";

import type { SettingsTarget } from "./settings-environment-filter";

/** The agents of the phone's hosts, grouped the same way desktop and web group them. */
export type Agent = RuntimeAgent<SettingsTarget>;
export type AgentHost = RuntimeAgentHost<SettingsTarget>;
export type { AgentStatus };
export { agentKey, agentStatus, runsOn, splitAgents };

export function fleetAgents(
  targets: ReadonlyArray<SettingsTarget>,
  providersByEnvironment: ReadonlyMap<string, ReadonlyArray<ServerProvider>>,
): ReadonlyArray<Agent> {
  return groupAgents(targets, providersByEnvironment);
}
