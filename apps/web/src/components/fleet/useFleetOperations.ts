import type { EnvironmentId, FleetOperationRequest } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { useState } from "react";

import { startFleetOperation } from "./fleetModels";
import { runFleet } from "./fleetRun";
import type { Fleet } from "./useFleet";

interface Started {
  readonly id: string;
  readonly request: FleetOperationRequest;
  readonly via: EnvironmentId;
}

/** Starts owner-approved fleet changes and remembers the ones this screen started. */
export function useFleetOperations(fleet: Pick<Fleet, "fleetClient" | "coordinator">) {
  const gt = useGT();
  const [started, setStarted] = useState<ReadonlyArray<Started>>([]);
  const [error, setError] = useState<string | null>(null);

  /**
   * Starts a change on `via` (the coordinator by default) for `hosts` (absent: every host). Every
   * way it does not start says why: resolves to that reason, or null once the host has taken it.
   */
  /**
   * Starts a change on `via` (the coordinator by default) for `hosts` (absent: every host): the
   * operation's id, or why it did not start. Nothing is shown; the caller says it where it asked.
   */
  async function begin(
    request: FleetOperationRequest,
    hosts?: ReadonlyArray<EnvironmentId>,
    on?: EnvironmentId | null,
  ): Promise<{ readonly id: string } | { readonly reason: string }> {
    const via = on === undefined ? fleet.coordinator : on;
    if (fleet.fleetClient === null || via === null) return { reason: gt`No host is connected.` };
    const result = await runFleet(startFleetOperation(fleet.fleetClient, via, request, hosts));
    if (!result.ok)
      return { reason: result.message ?? gt`Your host refused the change. Try again.` };
    const id = result.value.id;
    setStarted((entries) => [{ id, request, via }, ...entries.filter((entry) => entry.id !== id)]);
    return { id };
  }

  /**
   * Like `begin`, and says why it did not start in the screen's error: resolves to that reason,
   * or null once the host has taken it.
   */
  async function start(
    request: FleetOperationRequest,
    hosts?: ReadonlyArray<EnvironmentId>,
    on?: EnvironmentId | null,
  ): Promise<string | null> {
    setError(null);
    const started = await begin(request, hosts, on);
    if ("reason" in started) {
      setError(started.reason);
      return started.reason;
    }
    return null;
  }

  // Newest first; a newer share of an agent's sign-in replaces the one before it.
  const operations = started.filter(
    (entry, index) =>
      entry.request.kind !== "credential.propagate" ||
      started.findIndex(
        (other) =>
          other.request.kind === "credential.propagate" &&
          other.request.instanceId ===
            (entry.request as { readonly instanceId: string }).instanceId,
      ) === index,
  );
  return { operations, begin, start, error, setError };
}

export type FleetOperations = ReturnType<typeof useFleetOperations>;
