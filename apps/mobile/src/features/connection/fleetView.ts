import { fleetViewModel, type FleetViewModel } from "@t3tools/client-runtime/fleet";
import type {
  EnvironmentId,
  FleetHostProvider,
  FleetHostRecord,
  FleetMember,
  RepairDescriptor,
} from "@t3tools/contracts";

/** The connected host that answers for the fleet: the first one reporting a fleet build. */
export function fleetCoordinator(
  environmentIds: ReadonlyArray<EnvironmentId>,
  isFleetHost: (environmentId: EnvironmentId) => boolean,
): EnvironmentId | null {
  return environmentIds.find(isFleetHost) ?? null;
}

export type FleetAgentCellState = "signed-in" | "signed-out" | "off" | "missing" | "absent";

export function fleetAgentCellState(provider: FleetHostProvider | undefined): FleetAgentCellState {
  if (provider === undefined) return "absent";
  if (!provider.installed) return "missing";
  if (!provider.enabled) return "off";
  return provider.auth.status === "authenticated" ? "signed-in" : "signed-out";
}

export interface FleetRepairRow {
  readonly key: string;
  readonly environmentId: EnvironmentId;
  readonly descriptor: RepairDescriptor;
}

/** Each repair once, addressed to the host that reported it. */
export function fleetRepairRows(
  records: ReadonlyArray<FleetHostRecord>,
): ReadonlyArray<FleetRepairRow> {
  return records.flatMap((record) =>
    record.providers.flatMap((provider) =>
      (provider.repair ?? []).map((descriptor, index) => ({
        key: `${record.environmentId}:${provider.instanceId}:${descriptor.kind}:${index}`,
        environmentId: descriptor.subject.environmentId ?? record.environmentId,
        descriptor,
      })),
    ),
  );
}

export interface FleetView {
  readonly model: FleetViewModel;
  readonly repairs: ReadonlyArray<FleetRepairRow>;
}

export function fleetView(
  members: ReadonlyArray<FleetMember>,
  records: ReadonlyArray<FleetHostRecord>,
): FleetView {
  return { model: fleetViewModel(members, records), repairs: fleetRepairRows(records) };
}
