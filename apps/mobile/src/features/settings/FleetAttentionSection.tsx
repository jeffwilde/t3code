import {
  fleetAttention,
  fleetAttentionCopy,
  type FleetAttentionItem,
} from "@t3tools/client-runtime/fleet";
import { useGT, useLocale, useMessages } from "gt-react-native";
import { View } from "react-native";

import { ProviderIcon } from "../../components/ProviderIcon";
import { ControlPill } from "../../components/ui/ControlPill";
import { ListRowLayout } from "../../components/ui/ListRowLayout";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { RepairDetails } from "../connection/RepairActions";
import type { useFleet } from "../connection/useFleetView";
import { useStartRepair } from "../connection/useStartRepair";
import { SettingsSection } from "./components/SettingsSection";
import type { useFleetOperationStarter } from "./FleetOperations";
import { PHONE_INTERACTION_KINDS } from "./providerSignInMethods";
import { useAgentFleetSignIn } from "./useAgentFleetSignIn";

type Fleet = ReturnType<typeof useFleet>;
type Operations = ReturnType<typeof useFleetOperationStarter>;

/** What is wrong with the fleet's agents: one row per agent and problem, absent when all is well. */
export function FleetAttentionSection({
  fleet,
  operations,
}: {
  readonly fleet: Fleet;
  readonly operations: Operations;
}) {
  const gt = useGT();
  const items = fleet.view ? fleetAttention(fleet.view.model) : [];
  if (items.length === 0) return null;
  return (
    <SettingsSection title={gt`Needs attention`}>
      {items.map((item) => (
        <AttentionRow key={item.key} item={item} fleet={fleet} operations={operations} />
      ))}
    </SettingsSection>
  );
}

function AttentionRow({
  item,
  fleet,
  operations,
}: {
  readonly item: FleetAttentionItem;
  readonly fleet: Fleet;
  readonly operations: Operations;
}) {
  const gt = useGT();
  const messages = useMessages();
  const locale = useLocale();
  const startRepair = useStartRepair();
  const startSignIn = useAtomCommand(serverEnvironment.startProviderAuth, {
    reportFailure: false,
  });
  const fleetSignIn = useAgentFleetSignIn({
    fleet,
    operations,
    driver: item.driver,
    instanceId: item.instanceId,
  });
  const copy = fleetAttentionCopy(
    item,
    { shares: fleetSignIn?.plan.kind === "shared", locale },
    messages,
  );
  const first = item.hosts[0]!;
  const act = () => {
    switch (copy.action) {
      case "sign-in":
        void fleetSignIn?.signIn();
        return;
      case "share-sign-in":
        fleetSignIn?.shareNow();
        return;
      case "sign-in-on-host":
        // The host's own row below shows the steps of the sign-in this starts.
        if (item.instanceId === undefined) return;
        void startSignIn({
          environmentId: first.environmentId,
          input: { instanceId: item.instanceId, interactionKinds: PHONE_INTERACTION_KINDS },
        });
        return;
      case "install":
      case "update":
        void startRepair(first.environmentId, first.descriptor, "fleet");
    }
  };
  const latest = item.latest === undefined ? [] : [gt`Latest ${{ version: item.latest }}`];
  return (
    <View>
      <ListRowLayout
        leading={<ProviderIcon provider={item.driver} size={20} />}
        label={copy.title}
        description={copy.detail}
        accessory={<ControlPill variant="pill" label={copy.actionLabel} onPress={act} />}
      />
      <RepairDetails
        facts={[
          ...item.hosts.map((host) =>
            [host.name, host.version, host.descriptor.facts.manager].filter(Boolean).join("  "),
          ),
          ...latest,
        ]}
      />
    </View>
  );
}
