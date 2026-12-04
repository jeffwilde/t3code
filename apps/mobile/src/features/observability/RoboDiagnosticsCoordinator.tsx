import { useAtomValue } from "@effect/atom-react";
import { useEffect, useRef } from "react";

import { environmentCatalog } from "../../connection/catalog";
import { workspaceConnections } from "../../state/workspace";
import {
  installUncaughtErrorRecorder,
  onDiagnosticRefresh,
  recordDiagnosticEvents,
  roboDiagnosticsAvailable,
  setDiagnosticHostOrdinals,
  setDiagnosticSnapshot,
} from "./roboDiagnostics";
import {
  hostChangeEvents,
  hostOrdinals,
  hostSummary,
  type DiagnosticLabel,
  type HostConnection,
} from "./roboDiagnosticsModel";

/** Reports host connection changes to Robo Shared Diagnostics; renders nothing. */
export function RoboDiagnosticsCoordinator() {
  return roboDiagnosticsAvailable ? <HostConnectionReporter /> : null;
}

function HostConnectionReporter() {
  const environments = useAtomValue(workspaceConnections.environmentsAtom);
  const networkStatus = useAtomValue(environmentCatalog.networkStatusValueAtom);
  const reported = useRef<Map<string, DiagnosticLabel>>(new Map());
  const latest = useRef<{ hosts: ReadonlyArray<HostConnection>; online: boolean }>({
    hosts: [],
    online: true,
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- installs the process-wide error recorder once
  useEffect(() => installUncaughtErrorRecorder(), []);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- host connections change outside React; each change is reported to the Robo Apps broker
  useEffect(() => {
    const hosts: ReadonlyArray<HostConnection> = environments.map((environment) => ({
      environmentId: environment.environmentId,
      label: environment.environmentLabel,
      isEnabled: environment.isEnabled,
      connectionState: environment.connectionState,
    }));
    const online = networkStatus !== "offline";
    latest.current = { hosts, online };
    const { events, next } = hostChangeEvents(reported.current, hosts);
    reported.current = next;
    setDiagnosticHostOrdinals(hostOrdinals(hosts));
    setDiagnosticSnapshot(hostSummary(hosts, online));
    recordDiagnosticEvents(events);
  }, [environments, networkStatus]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a support session's refresh asks for every host's state again
  useEffect(
    () =>
      onDiagnosticRefresh(() => {
        const { events, next } = hostChangeEvents(new Map(), latest.current.hosts);
        reported.current = next;
        setDiagnosticSnapshot(hostSummary(latest.current.hosts, latest.current.online));
        recordDiagnosticEvents(events);
      }),
    [],
  );

  return null;
}
