import type { EnvironmentId, RepairDescriptor } from "@t3tools/contracts";
import { useGT } from "gt-react-native";
import { View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { ListActionRow } from "../../components/ui/ListActionRow";
import {
  clientUpgradeAvailable,
  openInstallerUpdate,
  readAndroidInstallEvidence,
} from "./clientInstallation";
import { repairActionsFor, repairFacts } from "./repairDescriptors";
import { useStartRepair } from "./useStartRepair";

/**
 * A repair in place of prose that would send the user out of the app. `onSignIn` and `onRetry`
 * belong to the row that shows it; Fix and Update are the same everywhere.
 */
export function RepairActions({
  environmentId,
  descriptor,
  disabled,
  scope = "host",
  onSignIn,
  onRetry,
}: {
  readonly environmentId: EnvironmentId;
  readonly descriptor: RepairDescriptor;
  readonly disabled?: boolean;
  readonly scope?: "fleet" | "host";
  readonly onSignIn?: () => void;
  readonly onRetry?: () => void;
}) {
  const gt = useGT();
  const startRepair = useStartRepair();
  const evidence = readAndroidInstallEvidence();
  const actions = repairActionsFor(descriptor, {
    canSignIn: onSignIn !== undefined,
    canUpdateClient: clientUpgradeAvailable(descriptor, evidence),
  });
  const facts = repairFacts(descriptor);
  return (
    <View className="gap-1">
      {facts.length > 0 ? (
        <Text selectable className="text-sm text-foreground-muted">
          {facts.join("\n")}
        </Text>
      ) : null}
      {actions.map((action) =>
        action === "sign-in" ? (
          <ListActionRow
            key={action}
            icon="person.crop.circle"
            label={gt`Sign in`}
            disabled={disabled}
            onPress={() => onSignIn?.()}
          />
        ) : action === "update-client" ? (
          <ListActionRow
            key={action}
            icon="arrow.down.circle"
            label={gt`Update this app`}
            disabled={disabled}
            onPress={() => {
              openInstallerUpdate();
            }}
          />
        ) : action === "fix-with-agent" ? (
          <ListActionRow
            key={action}
            icon="wrench.and.screwdriver"
            label={gt`Fix`}
            description={gt`An agent on the host makes the change.`}
            disabled={disabled}
            onPress={() => void startRepair(environmentId, descriptor, scope)}
          />
        ) : onRetry ? (
          <ListActionRow
            key={action}
            icon="arrow.clockwise"
            label={gt`Retry`}
            disabled={disabled}
            onPress={onRetry}
          />
        ) : null,
      )}
    </View>
  );
}
