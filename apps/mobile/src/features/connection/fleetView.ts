import { fleetViewModel, type FleetViewModel } from "@t3tools/client-runtime/fleet";
import type { EnvironmentId, FleetHostRecord, FleetMember } from "@t3tools/contracts";

/** The connected host that answers for the fleet: the first one reporting a fleet build. */
export function fleetCoordinator(
  environmentIds: ReadonlyArray<EnvironmentId>,
  isFleetHost: (environmentId: EnvironmentId) => boolean,
): EnvironmentId | null {
  return environmentIds.find(isFleetHost) ?? null;
}

export { hostsOnOtherVersions } from "@t3tools/client-runtime/fleet";

export interface FleetView {
  readonly model: FleetViewModel;
}

export function fleetView(
  members: ReadonlyArray<FleetMember>,
  records: ReadonlyArray<FleetHostRecord>,
): FleetView {
  return { model: fleetViewModel(members, records) };
}
