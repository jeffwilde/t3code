import type { EnvironmentId, RepairDescriptor } from "@t3tools/contracts";
import { useGT } from "gt-react-native";
import { useState } from "react";
import { Pressable, View } from "react-native";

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
 * A repair in place of prose that would send the user out of the app: exactly one button, and the
 * host's facts behind Details. `onSignIn` belongs to the row that shows it.
 */
export function RepairActions({
  environmentId,
  descriptor,
  disabled,
  scope = "host",
  onSignIn,
}: {
  readonly environmentId: EnvironmentId;
  readonly descriptor: RepairDescriptor;
  readonly disabled?: boolean;
  readonly scope?: "fleet" | "host";
  readonly onSignIn?: () => void;
}) {
  const gt = useGT();
  const startRepair = useStartRepair();
  const evidence = readAndroidInstallEvidence();
  const action = repairActionsFor(descriptor, {
    canSignIn: onSignIn !== undefined,
    canUpdateClient: clientUpgradeAvailable(descriptor, evidence),
  })[0];
  return (
    <View className="gap-1">
      {action === "sign-in" ? (
        <ListActionRow
          icon="person.crop.circle"
          label={gt`Sign in`}
          disabled={disabled}
          onPress={() => onSignIn?.()}
        />
      ) : action === "update-client" ? (
        <ListActionRow
          icon="arrow.down.circle"
          label={gt`Update this app`}
          disabled={disabled}
          onPress={() => {
            openInstallerUpdate();
          }}
        />
      ) : action === "fix-with-agent" ? (
        <ListActionRow
          icon="wrench.and.screwdriver"
          label={gt`Ask an agent to fix`}
          disabled={disabled}
          onPress={() => void startRepair(environmentId, descriptor, scope)}
        />
      ) : null}
      <RepairDetails
        showLabel={gt`Show what the host reported`}
        hideLabel={gt`Hide what the host reported`}
        facts={repairFacts(descriptor)}
      />
    </View>
  );
}

/** The host's technical facts, collapsed until asked for. */
/** A disclosure for raw facts; its labels name what it opens ("Host versions"), never "Details". */
export function RepairDetails({
  facts,
  showLabel,
  hideLabel,
}: {
  readonly facts: ReadonlyArray<string>;
  readonly showLabel: string;
  readonly hideLabel: string;
}) {
  const [open, setOpen] = useState(false);
  if (facts.length === 0) return null;
  return (
    <View className="gap-1 px-4 pb-2">
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        onPress={() => setOpen((value) => !value)}
      >
        <Text className="text-sm text-foreground-muted">{open ? hideLabel : showLabel}</Text>
      </Pressable>
      {open ? (
        <Text selectable className="text-sm text-foreground-muted">
          {facts.join("\n")}
        </Text>
      ) : null}
    </View>
  );
}
