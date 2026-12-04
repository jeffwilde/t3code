import { fleetViewModel, type FleetViewModel } from "@t3tools/client-runtime/fleet";
import type { EnvironmentId, FleetHostRecord, FleetMember } from "@t3tools/contracts";

/** The connected host that answers for the fleet: the first one reporting a fleet build. */
export function fleetCoordinator(
  environmentIds: ReadonlyArray<EnvironmentId>,
  isFleetHost: (environmentId: EnvironmentId) => boolean,
): EnvironmentId | null {
  return environmentIds.find(isFleetHost) ?? null;
}

/**
 * Hosts whose RoboCode build differs from the one most hosts run. Nothing stands out while the
 * hosts are split evenly, or fewer than two have reported.
 */
export function hostsOnOtherVersions(
  records: ReadonlyArray<Pick<FleetHostRecord, "environmentId" | "serverVersion">>,
): ReadonlySet<EnvironmentId> {
  const counts = new Map<string, number>();
  for (const record of records) {
    counts.set(record.serverVersion, (counts.get(record.serverVersion) ?? 0) + 1);
  }
  const [first, second] = [...counts.entries()].toSorted((left, right) => right[1] - left[1]);
  if (first === undefined || second === undefined || first[1] === second[1]) return new Set();
  return new Set(
    records
      .filter((record) => record.serverVersion !== first[0])
      .map((record) => record.environmentId),
  );
}

export interface FleetView {
  readonly model: FleetViewModel;
}

export function fleetView(
  members: ReadonlyArray<FleetMember>,
  records: ReadonlyArray<FleetHostRecord>,
): FleetView {
  return { model: fleetViewModel(members, records) };
}
