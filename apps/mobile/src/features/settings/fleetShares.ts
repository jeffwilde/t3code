import type { EnvironmentId } from "@t3tools/contracts";
import { useSyncExternalStore } from "react";

/** The latest sign-in share this phone started for an agent, wherever it was started. */
export interface FleetShare {
  readonly instanceId: string;
  readonly operationId: string;
  /** The host that runs it. */
  readonly via: EnvironmentId;
}

let shares: ReadonlyArray<FleetShare> = [];
const listeners = new Set<() => void>();

/** A newer share of an agent's sign-in replaces the one before it. */
export function rememberFleetShare(share: FleetShare): void {
  shares = [share, ...shares.filter((entry) => entry.instanceId !== share.instanceId)];
  for (const listener of listeners) listener();
}

export function fleetShares(): ReadonlyArray<FleetShare> {
  return shares;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useFleetShares(): ReadonlyArray<FleetShare> {
  return useSyncExternalStore(subscribe, fleetShares, fleetShares);
}
