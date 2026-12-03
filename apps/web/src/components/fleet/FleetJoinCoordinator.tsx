import { joinAttachedHosts } from "@t3tools/client-runtime/fleet";
import * as Effect from "effect/Effect";
import { useEffect, useRef } from "react";

import { useEnvironments } from "../../state/environments";
import { appFleetClient, deviceApprover } from "./appFleetClient";
import { attachedFleetHosts, joinKey } from "./fleetJoin.logic";

/**
 * Vouches the attached fleet hosts to each other once their sessions are live, and again whenever
 * that set changes. It runs here, not in the desktop's main process that attaches them
 * (fleetAutoAttach), because the sessions and this device's owner key live here.
 */
export function FleetJoinCoordinator() {
  const { environments } = useEnvironments();
  const joined = useRef<string | null>(null);
  const connected = environments
    .filter((environment) => environment.connection.phase === "connected")
    .map((environment) => environment.environmentId);
  const hosts = attachedFleetHosts(window.desktopBridge?.getFleetTargets?.() ?? null, connected);
  const key = joinKey(hosts);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- signs the fleet join when the attached hosts' sessions change
  useEffect(() => {
    const client = appFleetClient();
    if (client === null || hosts.length === 0 || joined.current === key) {
      return;
    }
    void Effect.runPromise(
      Effect.flatMap(deviceApprover, (approver) =>
        joinAttachedHosts({ rpc: client.rpc, hosts, approver }),
      ).pipe(
        Effect.as(true),
        Effect.orElseSucceed(() => false),
      ),
    ).then((ok) => {
      // A host that did not answer is joined on the next change of the attached set.
      if (ok) joined.current = key;
    });
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- `key` names exactly the hosts and origins joined
  }, [key]);

  return null;
}
