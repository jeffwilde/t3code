import { useNavigate } from "@tanstack/react-router";
import { T, useGT } from "gt-react";

import { setDefaultHost } from "../../state/primaryEnvironment";
import {
  useEnvironmentProviders,
  useEnvironments,
  usePrimaryEnvironmentId,
} from "../../state/environments";
import { FleetClientContext } from "./fleetClient";
import { overviewAgents, type OverviewStatus } from "./fleetOverview.logic";
import { FleetView } from "./FleetView";
import { useAppFleetClient } from "./appFleetClient";

/** The fleet's hosts and agents: fleet-wide actions where the hosts offer them. */
export function FleetArea() {
  const client = useAppFleetClient();
  const coordinator = usePrimaryEnvironmentId();
  const { environments } = useEnvironments();
  const providers = useEnvironmentProviders();
  const navigate = useNavigate();
  if (client !== null && coordinator !== null) {
    const labels = new Map(
      (providers.get(coordinator) ?? []).map((provider) => [
        provider.driver as string,
        provider.displayName ?? provider.driver,
      ]),
    );
    return (
      <FleetClientContext value={client}>
        <FleetView
          coordinator={coordinator}
          defaultHost={coordinator}
          onMakeDefault={setDefaultHost}
          connectedHosts={environments.map((environment) => ({
            environmentId: environment.environmentId,
            label: environment.label,
            origin: environment.displayUrl ?? environment.environmentId,
          }))}
          onPairNewHost={() => void navigate({ to: "/settings/connections" })}
          agentLabel={(driver) => labels.get(driver) ?? driver}
        />
      </FleetClientContext>
    );
  }
  return <FleetHostsOverview />;
}

/** Hosts and agents as this client sees them through its own connections. */
function FleetHostsOverview() {
  const gt = useGT();
  const { environments, isReady } = useEnvironments();
  const providers = useEnvironmentProviders();
  const agents = overviewAgents(
    environments.map((environment) => environment.environmentId),
    providers,
  );
  const nameOf = new Map(
    environments.map((environment) => [environment.environmentId, environment.label]),
  );
  if (environments.length === 0) {
    return (
      <p className="text-sm text-muted-foreground">
        {isReady ? <T>No host has connected yet.</T> : <T>Connecting to your hosts.</T>}
      </p>
    );
  }
  return (
    <section className="grid gap-4" aria-label={gt`Fleet`}>
      <ul className="grid gap-2">
        {environments.map((environment) => (
          <li
            key={environment.environmentId}
            className="flex items-center justify-between gap-3 rounded-lg border border-border/70 px-3 py-2.5 text-sm"
          >
            <span className="min-w-0 truncate text-foreground">{environment.label}</span>
            <span className="shrink-0 text-xs text-muted-foreground">
              {environment.connection.phase === "connected" ? gt`Connected` : gt`Not connected`}
            </span>
          </li>
        ))}
      </ul>
      {agents.length > 0 ? (
        <ul className="grid gap-2">
          {agents.map((agent) => (
            <li key={agent.key} className="grid gap-1 text-sm" aria-label={agent.label}>
              <span className="text-foreground">{agent.label}</span>
              <span className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
                {agent.hosts.map((host) => (
                  <span key={host.environmentId}>
                    {nameOf.get(host.environmentId) ?? host.environmentId}:{" "}
                    <OverviewStatusText status={host.status} />
                  </span>
                ))}
              </span>
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}

function OverviewStatusText({ status }: { readonly status: OverviewStatus }) {
  const gt = useGT();
  switch (status) {
    case "ready":
      return gt`Ready`;
    case "signed-out":
      return gt`Needs sign-in`;
    case "checking":
      return gt`Checking`;
    case "off":
      return gt`Off`;
    case "missing":
      return gt`Not on this host`;
  }
}
