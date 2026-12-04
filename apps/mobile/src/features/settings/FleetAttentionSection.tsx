import {
  fleetAttention,
  fleetAttentionCopy,
  type FleetAttentionItem,
} from "@t3tools/client-runtime/fleet";
import { useNavigation } from "@react-navigation/native";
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
import { useFleetShares } from "./fleetShares";
import { ShareLeftBehind, shareAgent } from "./ShareLeftBehind";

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
  const shares = useFleetShares();
  const view = fleet.view?.model;
  const items = view ? fleetAttention(view) : [];
  const members = view?.hosts.map((host) => host.member) ?? [];
  // A share that left hosts behind belongs here even after those hosts report signed in.
  const leftBehind = view
    ? shares.flatMap((share) => {
        const named = shareAgent(view, share.instanceId);
        return named === null ? [] : [{ share, ...named }];
      })
    : [];
  const rows = (standalone: boolean) =>
    leftBehind.map(({ share, agent, driver }) => (
      <ShareLeftBehind
        key={share.operationId}
        share={share}
        agent={agent}
        driver={driver}
        members={members}
        operations={operations}
        standalone={standalone}
      />
    ));
  if (items.length === 0) return <>{rows(true)}</>;
  return (
    <SettingsSection title={gt`Needs attention`}>
      {rows(false)}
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
  const navigation = useNavigation();
  const startRepair = useStartRepair();
  // The agent's screen owns its sign-in, and shows the steps of one that is running.
  const openAgent = () => navigation.navigate("SettingsAgentDetail", { agentKey: item.agentKey });
  const startSignIn = useAtomCommand(serverEnvironment.startProviderAuth, {
    reportFailure: false,
  });
  const fleetSignIn = useAgentFleetSignIn({
    fleet,
    operations,
    agentKey: item.agentKey,
    // Only a sign-in needs to know how the agent signs in.
    instanceId: item.problem === "sign-in" ? item.instanceId : undefined,
  });
  const ready = fleetSignIn?.status === "ready" ? fleetSignIn : undefined;
  const copy = fleetAttentionCopy(
    item,
    { shares: ready?.plan.kind === "shared", locale, coordinator: fleet.coordinator },
    messages,
  );
  const first = item.hosts[0]!;
  const act = () => {
    switch (copy.action) {
      case "sign-in":
        openAgent();
        return;
      case "share-sign-in":
        ready?.shareNow();
        return;
      case "sign-in-on-host":
        if (item.instanceId === undefined) return;
        void startSignIn({
          environmentId: first.environmentId,
          input: { instanceId: item.instanceId, interactionKinds: PHONE_INTERACTION_KINDS },
        });
        openAgent();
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
        accessory={
          // Until the coordinator says how this agent signs in, no sign-in is offered.
          item.problem === "sign-in" && fleetSignIn?.status === "checking" ? null : (
            <ControlPill variant="pill" label={copy.actionLabel} onPress={act} />
          )
        }
      />
      <RepairDetails
        showLabel={item.problem === "sign-in" ? gt`Show hosts` : gt`Show each host's version`}
        hideLabel={item.problem === "sign-in" ? gt`Hide hosts` : gt`Hide each host's version`}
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
