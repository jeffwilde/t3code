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
  async function start(
    request: FleetOperationRequest,
    hosts?: ReadonlyArray<EnvironmentId>,
    on?: EnvironmentId | null,
  ): Promise<string | null> {
    const via = on === undefined ? fleet.coordinator : on;
    if (fleet.fleetClient === null || via === null) {
      const reason = gt`No host is connected.`;
      setError(reason);
      return reason;
    }
    setError(null);
    const result = await runFleet(startFleetOperation(fleet.fleetClient, via, request, hosts));
    if (!result.ok) {
      const reason = result.message ?? gt`Your host refused the change. Try again.`;
      setError(reason);
      return reason;
    }
    const id = result.value.id;
    setStarted((entries) => [{ id, request, via }, ...entries.filter((entry) => entry.id !== id)]);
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
  return { operations, start, error, setError };
}

export type FleetOperations = ReturnType<typeof useFleetOperations>;
