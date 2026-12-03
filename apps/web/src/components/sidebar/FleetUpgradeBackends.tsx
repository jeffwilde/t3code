import { useAtomValue } from "@effect/atom-react";
import { useEffect } from "react";

import { fleetPrivateWeb } from "../../fleetPrivate";
import { useEnvironments } from "../../state/environments";
import { hostEnvironmentIdAtom } from "../../state/primaryEnvironment";

/** Tells the desktop updater which session servers an upgrade would leave running. */
export function FleetUpgradeBackends() {
  const { environments } = useEnvironments();
  const hostEnvironmentId = useAtomValue(hostEnvironmentIdAtom);

  useEffect(() => {
    if (!fleetPrivateWeb) return;
    const report = window.desktopBridge?.reportRunningBackends;
    if (report === undefined) return;
    const servers = environments.flatMap((environment) => {
      if (environment.connection.phase !== "connected") return [];
      const descriptor = environment.serverConfig?.environment;
      if (descriptor === undefined) return [];
      return [
        {
          serverVersion: descriptor.serverVersion,
          orchestrationProtocol: descriptor.orchestrationProtocolVersion ?? null,
          replacedWithApp: environment.environmentId === hostEnvironmentId,
        },
      ];
    });
    void report(servers);
  }, [environments, hostEnvironmentId]);

  return null;
}
