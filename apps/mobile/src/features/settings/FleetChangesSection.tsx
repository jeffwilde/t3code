import { useFleet } from "../connection/useFleetView";
import { ChangesSection } from "./ChangesSection";
import { FleetOperationCard, useFleetOperationStarter } from "./FleetOperations";

/** The fleet's change policy, as its coordinator reports it, with the changes started here. */
export function FleetChangesSection() {
  const fleet = useFleet();
  const operations = useFleetOperationStarter(fleet.coordinator);
  const coordinator = fleet.coordinator;
  const hosts = fleet.view?.model.hosts ?? [];
  const policy = hosts.find((host) => host.member.environmentId === coordinator)?.record?.change
    .policy;
  if (coordinator === null || policy === undefined) return null;
  const members = hosts.map((host) => host.member);
  return (
    <>
      <ChangesSection
        policy={policy}
        members={members}
        onChange={(next, targets) =>
          void operations.startOperation({ kind: "policy.change", policy: next }, targets)
        }
      />
      {operations.operationIds.map((operationId) => (
        <FleetOperationCard
          key={operationId}
          coordinator={coordinator}
          operationId={operationId}
          members={members}
          operations={operations}
          onSettled={fleet.refresh}
        />
      ))}
    </>
  );
}
