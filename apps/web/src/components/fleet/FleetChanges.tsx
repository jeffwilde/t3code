import { fleetOperationKindLabel } from "@t3tools/client-runtime/contract-labels";
import {
  PROVIDER_DISPLAY_NAMES,
  ProviderDriverKind,
  type FleetMember,
  type FleetOperationRequest,
} from "@t3tools/contracts";
import { useGT, useMessages } from "gt-react";

import { Alert, AlertDescription } from "../ui/alert";
import { FleetOperationPanel } from "./FleetOperationPanel";
import type { Fleet } from "./useFleet";
import type { FleetOperations } from "./useFleetOperations";

/** What a change does, as one plain sentence. */
function useChangeTitle(members: ReadonlyArray<FleetMember>, agentLabel: string | undefined) {
  const gt = useGT();
  const messages = useMessages();
  const hostName = (environmentId: string) =>
    members.find((member) => member.environmentId === environmentId)?.name ?? environmentId;
  return (request: FleetOperationRequest) => {
    switch (request.kind) {
      case "credential.propagate":
        return gt`Sharing ${{
          agent:
            agentLabel ??
            PROVIDER_DISPLAY_NAMES[ProviderDriverKind.make(request.instanceId)] ??
            request.instanceId,
        }} sign-in`;
      case "host.remove":
        return gt`Removing ${{ host: hostName(request.environmentId) }}`;
      case "host.add":
        return gt`Adding a host`;
      case "policy.change":
        return gt`Changing how updates roll out`;
      default:
        return fleetOperationKindLabel(request.kind, messages);
    }
  };
}

/** The changes this screen started, newest first, and why the last one did not start. */
export function FleetChanges({
  fleet,
  operations,
  agentLabel,
}: {
  readonly fleet: Fleet;
  readonly operations: FleetOperations;
  /** The agent a shared sign-in is for, as its screen names it. */
  readonly agentLabel?: string;
}) {
  const title = useChangeTitle(fleet.members, agentLabel);
  return (
    <>
      {operations.error ? (
        <Alert variant="error">
          <AlertDescription>{operations.error}</AlertDescription>
        </Alert>
      ) : null}
      {operations.operations.map((entry) => (
        <div key={entry.id} className="rounded-xl border border-border/60 bg-card/40 px-4 py-3">
          <FleetOperationPanel
            coordinator={entry.via}
            operationId={entry.id}
            members={fleet.members}
            title={title(entry.request)}
            {...(agentLabel === undefined ? {} : { providerLabel: agentLabel })}
          />
        </div>
      ))}
    </>
  );
}
