import type { EnvironmentId } from "@t3tools/contracts";
import { useNavigation } from "@react-navigation/native";
import { useGT } from "gt-react-native";
import { useState } from "react";

import { AppText as Text } from "../../components/ui/AppText";
import { ControlPill } from "../../components/ui/ControlPill";
import * as Dialog from "../../components/ui/Dialog";
import { ListActionRow } from "../../components/ui/ListActionRow";
import { ListRowLayout } from "../../components/ui/ListRowLayout";
import { Menu } from "../../components/ui/Menu";
import { useSavedRemoteConnections } from "../../state/use-remote-environment-registry";
import {
  cancelFleetAttach,
  requestFleetAttach,
  useFleetAttachReport,
  type FleetHostAttachState,
} from "../connection/fleetAttachKick";
import { installationFleetAdapters } from "../connection/fleetBootstrap";
import {
  roboFailureReason,
  useFleetSignIn,
  useRoboFailureText,
} from "../connection/FleetSignInOffer";
import { hostsOnOtherVersions } from "../connection/fleetView";
import { signOutOfRobo, useRoboAccount } from "../connection/roboAccount";
import type { useFleet } from "../connection/useFleetView";
import { SettingsSection } from "./components/SettingsSection";
import { FleetOperationCard, type useFleetOperationStarter } from "./FleetOperations";

/**
 * Who is signed in to RoboCode on this device, and the one list of its hosts. Shown only when the
 * bootstrap names a Robo owner identity.
 */
export function FleetAccountSection({
  fleet,
  operations,
}: {
  readonly fleet: ReturnType<typeof useFleet>;
  readonly operations: ReturnType<typeof useFleetOperationStarter>;
}) {
  const gt = useGT();
  const navigation = useNavigation();
  const { robo, directory } = installationFleetAdapters();
  const account = useRoboAccount();
  const report = useFleetAttachReport();
  const { savedConnectionsById } = useSavedRemoteConnections();
  const { signIn, signingIn, failure } = useFleetSignIn(robo);
  const failureText = useRoboFailureText(failure);
  // null: no failure; "": a failure that gave no reason.
  const [signOutFailure, setSignOutFailure] = useState<string | null>(null);
  if (robo === null) return null;

  const signOut = () =>
    Dialog.confirm({
      title: gt`Sign out of Robo?`,
      message: gt`This removes the Robo account from this device. Your hosts and conversations stay.`,
      confirmText: gt`Sign out`,
      destructive: true,
      onConfirm: () => {
        setSignOutFailure(null);
        cancelFleetAttach();
        signOutOfRobo(robo).catch((error: unknown) =>
          setSignOutFailure(roboFailureReason(error) ?? ""),
        );
      },
    });

  const stateLabel: Record<FleetHostAttachState, string> = {
    connected: gt`Connected`,
    attaching: gt`Connecting…`,
    waiting: gt`Waiting for the host`,
    offline: gt`Offline. Retrying.`,
    failed: gt`Could not connect`,
  };
  const records = (fleet.view?.model.hosts ?? []).flatMap(({ record }) => record ?? []);
  const drifted = hostsOnOtherVersions(records);
  const members = fleet.view?.model.hosts.map((host) => host.member) ?? [];
  const everyHost = members.map((member) => member.environmentId);
  const hosts = [...report.hosts].sort((left, right) =>
    left.label.localeCompare(right.label, undefined, { sensitivity: "base" }),
  );
  const signedIn = account.phase === "signed-in";

  return (
    <>
      <SettingsSection title={gt`Robo account`}>
        {account.phase === "unavailable" ? (
          <Text className="p-4 text-sm text-foreground-muted">
            {gt`This build cannot sign in with Robo.`}
          </Text>
        ) : signedIn ? (
          <ListRowLayout
            icon="person.crop.circle"
            label={account.name ?? gt`Signed in`}
            description={gt`Robo account`}
            accessory={
              <Menu
                accessible
                accessibilityRole="button"
                accessibilityLabel={gt`Robo account options`}
                actions={[
                  {
                    id: "signOut",
                    title: gt`Sign out`,
                    image: "rectangle.portrait.and.arrow.right",
                    attributes: { destructive: true },
                  },
                ]}
                onPressAction={({ nativeEvent }) => {
                  if (nativeEvent.event === "signOut") signOut();
                }}
              >
                <ControlPill icon="ellipsis" accessibilityLabel={gt`Robo account options`} />
              </Menu>
            }
          />
        ) : (
          <ListActionRow
            icon="person.crop.circle"
            label={gt`Sign in with Robo`}
            description={gt`Finds your hosts and connects to all of them.`}
            loading={account.phase === "checking" || signingIn}
            onPress={signIn}
          />
        )}
        {failureText !== null ? (
          <Text accessibilityRole="alert" className="p-4 text-sm text-danger-foreground">
            {failureText}
          </Text>
        ) : null}
        {signOutFailure !== null ? (
          <Text accessibilityRole="alert" className="p-4 text-sm text-danger-foreground">
            {signOutFailure.length > 0
              ? gt`Sign-out did not finish: ${{ reason: signOutFailure }}`
              : gt`Sign-out did not finish. Try again.`}
          </Text>
        ) : null}
      </SettingsSection>
      {signedIn ? (
        <SettingsSection title={gt`Hosts`}>
          {report.source === "pin" && directory?.ref ? (
            <Text className="p-4 text-sm text-foreground-muted">
              {gt`Could not reach the Robo directory. Showing the hosts this device already knows.`}
            </Text>
          ) : null}
          {hosts.map((host) => {
            const environmentId = host.environmentId as EnvironmentId;
            const state = stateLabel[host.state];
            const description =
              host.state === "connected" && drifted.has(environmentId)
                ? gt`${{ state }} · Different version from other hosts`
                : state;
            return host.state === "failed" ? (
              <ListRowLayout
                key={host.environmentId}
                icon="server.rack"
                label={host.label}
                description={description}
                accessory={
                  <ControlPill
                    variant="pill"
                    label={gt`Retry`}
                    accessibilityLabel={gt`Retry ${{ host: host.label }}`}
                    onPress={requestFleetAttach}
                  />
                }
              />
            ) : (
              <ListActionRow
                key={host.environmentId}
                icon="server.rack"
                label={host.label}
                description={description}
                disabled={savedConnectionsById[environmentId] === undefined}
                onPress={() => navigation.navigate("SettingsEnvironmentDetail", { environmentId })}
              />
            );
          })}
          {fleet.error ? (
            <Text accessibilityRole="alert" className="p-4 text-sm text-danger-foreground">
              {fleet.error}
            </Text>
          ) : null}
          {fleet.coordinator !== null ? (
            <ListActionRow
              icon="plus"
              label={gt`Add a host`}
              description={gt`Install RoboCode on another machine and add it here.`}
              onPress={() => void operations.startOperation({ kind: "host.add" }, everyHost)}
            />
          ) : null}
        </SettingsSection>
      ) : null}
      {fleet.coordinator !== null
        ? operations.operationIds.map((operationId) => (
            <FleetOperationCard
              key={operationId}
              coordinator={fleet.coordinator!}
              operationId={operationId}
              members={members}
              operations={operations}
              onSettled={fleet.refresh}
            />
          ))
        : null}
    </>
  );
}
