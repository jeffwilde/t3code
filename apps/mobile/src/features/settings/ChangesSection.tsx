import {
  FleetOperationKind,
  type ChangeDeploy,
  type ChangePolicy,
  type ChangePush,
  type EnvironmentId,
  type FleetMember,
} from "@t3tools/contracts";
import { useGT } from "gt-react-native";
import { View } from "react-native";

import * as Dialog from "../../components/ui/Dialog";
import { AppText as Text } from "../../components/ui/AppText";
import { ControlPill } from "../../components/ui/ControlPill";
import {
  changePolicyEntries,
  withChangePolicySetting,
  type ChangePolicyField,
} from "../connection/changePolicy";
import { SettingsSection } from "./components/SettingsSection";

/**
 * How an agent's change reaches the fleet, for the default and per kind (S9). Every switch asks
 * first: the user confirms here, and the hosts ask again before they apply the new policy.
 */
export function ChangesSection({
  policy,
  members,
  onChange,
}: {
  readonly policy: ChangePolicy;
  readonly members: ReadonlyArray<FleetMember>;
  readonly onChange: (policy: ChangePolicy, targets: ReadonlyArray<EnvironmentId>) => void;
}) {
  const gt = useGT();
  const pushLabel: Record<ChangePush, string> = {
    merge: gt`Merge`,
    "pull-request": gt`Pull request`,
  };
  const deployLabel: Record<ChangeDeploy, string> = {
    automatic: gt`Automatic`,
    ask: gt`Ask first`,
  };
  const targets = members.map((member) => member.environmentId);
  const hostNames = members.map((member) => member.name).join(", ");

  function ask(
    kind: string | null,
    field: ChangePolicyField,
    value: ChangePush | ChangeDeploy,
    label: string,
  ) {
    const scope = kind ?? gt`every kind of change`;
    Dialog.alert(
      gt`Change how changes reach the fleet?`,
      gt`${{ scope }}: ${{ label }}. Applies to ${{ hosts: hostNames }}.`,
      [
        { text: gt`Cancel`, style: "cancel" },
        {
          text: gt`Change`,
          onPress: () => onChange(withChangePolicySetting(policy, kind, field, value), targets),
        },
      ],
    );
  }

  return (
    <SettingsSection title={gt`Changes`}>
      {changePolicyEntries(policy, FleetOperationKind.literals).map((entry) => (
        <View key={entry.kind ?? ""} className="gap-2 px-4 py-3">
          <Text className="text-base text-foreground">{entry.kind ?? gt`Default`}</Text>
          <View className="flex-row flex-wrap gap-2">
            {(["merge", "pull-request"] as const).map((push) => (
              <ControlPill
                key={push}
                variant={entry.push === push ? "primary" : "pill"}
                label={pushLabel[push]}
                accessibilityLabel={gt`Push ${{ kind: entry.kind ?? gt`default` }}: ${{ mode: pushLabel[push] }}`}
                onPress={() => {
                  if (entry.push !== push) ask(entry.kind, "push", push, pushLabel[push]);
                }}
              />
            ))}
            {(["automatic", "ask"] as const).map((deploy) => (
              <ControlPill
                key={deploy}
                variant={entry.deploy === deploy ? "primary" : "pill"}
                label={deployLabel[deploy]}
                accessibilityLabel={gt`Deploy ${{ kind: entry.kind ?? gt`default` }}: ${{ mode: deployLabel[deploy] }}`}
                onPress={() => {
                  if (entry.deploy !== deploy)
                    ask(entry.kind, "deploy", deploy, deployLabel[deploy]);
                }}
              />
            ))}
          </View>
        </View>
      ))}
    </SettingsSection>
  );
}
