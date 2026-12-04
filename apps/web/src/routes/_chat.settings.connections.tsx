import { createFileRoute } from "@tanstack/react-router";

import { FleetHostsSettings } from "../components/fleet/FleetHostsSettings";
import { ConnectionsSettings } from "../components/settings/ConnectionsSettings";
import { fleetPrivateWeb } from "../fleetPrivate";

function SettingsConnectionsRoute() {
  const search = Route.useSearch();
  // RoboCode: the Robo account and one list of its hosts.
  if (fleetPrivateWeb) return <FleetHostsSettings hostId={search.host} />;
  return <ConnectionsSettings view="environments" />;
}

export const Route = createFileRoute("/_chat/settings/connections")({
  validateSearch: (raw: Record<string, unknown>): { host?: string } =>
    typeof raw.host === "string" && raw.host.length > 0 && raw.host.length <= 256
      ? { host: raw.host }
      : {},
  component: SettingsConnectionsRoute,
});
