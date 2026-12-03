import { useAtomValue } from "@effect/atom-react";
import { PROVIDER_DISPLAY_NAMES, type EnvironmentId } from "@t3tools/contracts";
import { useNavigation } from "@react-navigation/native";
import { useGT } from "gt-react-native";
import { View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { ListActionRow } from "../../components/ui/ListActionRow";
import { environmentServerConfigsAtom } from "../../state/server";
import {
  fleetAgentCellState,
  fleetCoordinator,
  type FleetAgentCellState,
} from "../connection/fleetView";
import { RepairActions } from "../connection/RepairActions";
import { useFleetView } from "../connection/useFleetView";
import { SettingsSection } from "./components/SettingsSection";
import { ChangesSection } from "./ChangesSection";
import { FleetOperationCard, useFleetOperationStarter } from "./FleetOperations";
import * as Dialog from "../../components/ui/Dialog";

/** The fleet as its hosts report it: every host, every agent on each, and what needs fixing. */
export function FleetSection({
  connectedEnvironmentIds,
}: {
  readonly connectedEnvironmentIds: ReadonlyArray<EnvironmentId>;
}) {
  const gt = useGT();
  const navigation = useNavigation();
  const serverConfigs = useAtomValue(environmentServerConfigsAtom);
  const coordinator = fleetCoordinator(
    connectedEnvironmentIds,
    (environmentId) => serverConfigs.get(environmentId)?.environment.capabilities.fleet === true,
  );
  const { view, error, loading, refresh } = useFleetView(coordinator);
  const { operationIds, startOperation } = useFleetOperationStarter(coordinator);
  if (coordinator === null) return null;
  const members = view?.model.hosts.map((host) => host.member) ?? [];
  const everyHost = members.map((member) => member.environmentId);
  const policy = view?.model.hosts.find((host) => host.member.environmentId === coordinator)?.record
    ?.change.policy;
  // The walkthrough names the instance as the coordinator knows it, else the first host that has it.
  const agentInstance = (agent: NonNullable<typeof view>["model"]["agents"][number]) =>
    (
      agent.hosts.find((cell) => cell.environmentId === coordinator)?.provider ??
      agent.hosts.find((cell) => cell.provider !== undefined)?.provider
    )?.instanceId;
  const removeHost = (environmentId: EnvironmentId, name: string) =>
    Dialog.alert(
      gt`Remove ${{ host: name }} from the fleet?`,
      gt`The other hosts stop trusting it, and credentials it held are marked exposed.`,
      [
        { text: gt`Cancel`, style: "cancel" },
        {
          text: gt`Remove`,
          style: "destructive",
          onPress: () =>
            void startOperation(
              { kind: "host.remove", environmentId },
              everyHost,
              everyHost.filter((id) => id !== environmentId),
            ),
        },
      ],
    );
  const cellLabel: Record<FleetAgentCellState, string> = {
    "signed-in": gt`Signed in`,
    "signed-out": gt`Not signed in`,
    off: gt`Turned off`,
    missing: gt`Not installed`,
    absent: gt`Not reported`,
  };
  const connected = new Set(connectedEnvironmentIds);
  return (
    <View className="gap-6 pb-6">
      <SettingsSection title={gt`Fleet`}>
        {view?.model.hosts.map(({ member, record }) => (
          <ListActionRow
            key={member.environmentId}
            icon="server.rack"
            label={member.name}
            description={
              record
                ? gt`Version ${{ version: record.serverVersion }}${{
                    route: record.installation.route ? ` · ${record.installation.route.label}` : "",
                  }}`
                : gt`Has not reported yet`
            }
            disabled={!connected.has(member.environmentId)}
            onPress={() =>
              navigation.navigate("SettingsEnvironmentDetail", {
                environmentId: member.environmentId,
              })
            }
          />
        ))}
        {error ? (
          <Text accessibilityRole="alert" className="p-4 text-danger-foreground">
            {error}
          </Text>
        ) : null}
        {view?.model.hosts
          .filter(({ member }) => member.environmentId !== coordinator)
          .map(({ member }) => (
            <ListActionRow
              key={`remove:${member.environmentId}`}
              icon="slash.circle"
              tone="danger"
              label={gt`Remove ${{ host: member.name }}`}
              onPress={() => removeHost(member.environmentId, member.name)}
            />
          ))}
        <ListActionRow
          icon="plus"
          label={gt`Add a host`}
          description={gt`The installation sets up the new host.`}
          onPress={() => void startOperation({ kind: "host.add" }, everyHost)}
        />
        <ListActionRow
          icon="arrow.clockwise"
          label={gt`Refresh`}
          loading={loading}
          onPress={refresh}
        />
      </SettingsSection>
      {view && view.model.agents.length > 0 ? (
        <SettingsSection title={gt`Agents`}>
          {view.model.agents.map((agent) => (
            <View key={agent.driver} className="gap-1 px-4 py-3">
              <Text className="text-base text-foreground">
                {PROVIDER_DISPLAY_NAMES[agent.driver] ?? agent.driver}
              </Text>
              {agent.hosts.map((cell) => {
                const member = view.model.hosts.find(
                  (host) => host.member.environmentId === cell.environmentId,
                )?.member;
                const version = cell.provider?.version ? ` · ${cell.provider.version}` : "";
                return (
                  <Text key={cell.environmentId} className="text-sm text-foreground-muted">
                    {`${member?.name ?? cell.environmentId}: ${cellLabel[fleetAgentCellState(cell.provider)]}${version}`}
                  </Text>
                );
              })}
              {agentInstance(agent) ? (
                <ListActionRow
                  icon="person.crop.circle"
                  label={gt`Sign in on every host`}
                  description={gt`One sign-in, shared with the hosts where the provider allows it.`}
                  onPress={() =>
                    void startOperation(
                      { kind: "signin.walkthrough", instanceId: agentInstance(agent)! },
                      everyHost,
                    )
                  }
                />
              ) : null}
            </View>
          ))}
          <ListActionRow
            icon="person.crop.circle"
            label={gt`Sign in to agents`}
            onPress={() => navigation.navigate("SettingsProviderAccounts")}
          />
        </SettingsSection>
      ) : null}
      {operationIds.map((operationId) => (
        <FleetOperationCard
          key={operationId}
          coordinator={coordinator}
          operationId={operationId}
          members={members}
        />
      ))}
      {policy ? (
        <ChangesSection
          policy={policy}
          members={members}
          onChange={(next, targets) =>
            void startOperation({ kind: "policy.change", policy: next }, targets)
          }
        />
      ) : null}
      {view && view.repairs.length > 0 ? (
        <SettingsSection title={gt`Needs attention`}>
          {view.repairs.map((row) => (
            <View key={row.key} className="px-4 py-2">
              <Text className="text-sm text-foreground">
                {`${view.model.hosts.find((host) => host.member.environmentId === row.environmentId)?.member.name ?? row.environmentId} · ${row.descriptor.kind}`}
              </Text>
              <RepairActions
                environmentId={row.environmentId}
                descriptor={row.descriptor}
                scope="fleet"
                onRetry={refresh}
                {...(row.descriptor.kind === "provider.auth"
                  ? { onSignIn: () => navigation.navigate("SettingsProviderAccounts") }
                  : {})}
              />
            </View>
          ))}
        </SettingsSection>
      ) : null}
    </View>
  );
}
