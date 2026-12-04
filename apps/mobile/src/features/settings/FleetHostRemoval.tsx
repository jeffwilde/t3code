import type { EnvironmentId } from "@t3tools/contracts";
import { useGT } from "gt-react-native";

import { AppText as Text } from "../../components/ui/AppText";
import * as Dialog from "../../components/ui/Dialog";
import { ListActionRow } from "../../components/ui/ListActionRow";
import { useFleet } from "../connection/useFleetView";
import { SettingsSection } from "./components/SettingsSection";
import { FleetOperationCard, useFleetOperationStarter } from "./FleetOperations";

/** Removing a fleet host, at the bottom of its own detail screen. */
export function FleetHostRemoval({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const gt = useGT();
  const fleet = useFleet();
  const operations = useFleetOperationStarter(fleet.coordinator);
  const coordinator = fleet.coordinator;
  const members = fleet.view?.model.hosts.map((host) => host.member) ?? [];
  const member = members.find((entry) => entry.environmentId === environmentId);
  if (coordinator === null || member === undefined) return null;
  const everyHost = members.map((entry) => entry.environmentId);
  const host = member.name;
  const remove = () =>
    Dialog.alert(
      gt`Remove ${{ host }}?`,
      gt`Your other hosts stop trusting ${{ host }}, and it gets no new Codex tokens. ${{ host }} keeps the other sign-ins it already has. To cut them off, sign in to each agent again.`,
      [
        { text: gt`Cancel`, style: "cancel" },
        {
          text: gt`Remove`,
          style: "destructive",
          onPress: () =>
            void operations.startOperation(
              { kind: "host.remove", environmentId },
              everyHost,
              everyHost.filter((id) => id !== environmentId),
            ),
        },
      ],
    );
  return (
    <>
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
      <SettingsSection>
        {environmentId === coordinator ? (
          <Text className="p-4 text-sm text-foreground-muted">
            {gt`This host coordinates the others and cannot be removed here.`}
          </Text>
        ) : (
          <ListActionRow icon="trash" tone="danger" label={gt`Remove host`} onPress={remove} />
        )}
      </SettingsSection>
    </>
  );
}
