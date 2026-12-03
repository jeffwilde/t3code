import type { EnvironmentId } from "@t3tools/contracts";
import { useNavigation } from "@react-navigation/native";
import { useGT } from "gt-react-native";
import { useState } from "react";

import { AppText as Text } from "../../components/ui/AppText";
import * as Dialog from "../../components/ui/Dialog";
import { ListActionRow } from "../../components/ui/ListActionRow";
import { useSavedRemoteConnections } from "../../state/use-remote-environment-registry";
import {
  cancelFleetAttach,
  requestFleetAttach,
  useFleetAttachReport,
  type FleetHostAttachState,
} from "../connection/fleetAttachKick";
import { installationFleetAdapters } from "../connection/fleetBootstrap";
import { useFleetSignIn } from "../connection/FleetSignInOffer";
import { signOutOfRobo, useRoboAccount } from "../connection/roboAccount";
import { SettingsSection } from "./components/SettingsSection";

/**
 * The installation's owner account and this client's attachment to each fleet host. Shown only
 * when the bootstrap names a Robo owner identity.
 */
export function FleetAccountSection() {
  const gt = useGT();
  const navigation = useNavigation();
  const { robo, directory } = installationFleetAdapters();
  const account = useRoboAccount();
  const report = useFleetAttachReport();
  const { savedConnectionsById } = useSavedRemoteConnections();
  const { signIn, signingIn, failed } = useFleetSignIn(robo);
  const [signOutFailed, setSignOutFailed] = useState(false);
  if (robo === null) return null;

  const signOut = () =>
    Dialog.confirm({
      title: gt`Sign out of Robo?`,
      message: gt`This removes the Robo account from this device. Saved hosts and conversations stay.`,
      confirmText: gt`Sign out`,
      destructive: true,
      onConfirm: () => {
        setSignOutFailed(false);
        cancelFleetAttach();
        signOutOfRobo(robo).catch(() => setSignOutFailed(true));
      },
    });

  const stateLabel: Record<FleetHostAttachState, string> = {
    connected: gt`Connected`,
    attaching: gt`Connecting`,
    waiting: gt`Waiting for the host`,
    offline: gt`Offline. This device will retry.`,
    failed: gt`Could not connect`,
  };
  const attaching = report.phase === "attaching";

  return (
    <SettingsSection title={gt`Fleet account`}>
      {account.phase === "unavailable" ? (
        <Text className="p-4 text-sm text-foreground-muted">
          {gt`This build cannot sign in with Robo.`}
        </Text>
      ) : account.phase === "signed-in" ? (
        <ListActionRow
          icon="person.crop.circle"
          label={account.name ?? gt`Signed in`}
          description={gt`Robo account. Tap to sign out.`}
          onPress={signOut}
        />
      ) : (
        <ListActionRow
          icon="person.crop.circle"
          label={gt`Sign in with Robo`}
          description={gt`Connects this device to every host in your fleet.`}
          loading={account.phase === "checking" || signingIn}
          onPress={signIn}
        />
      )}
      {failed ? (
        <Text accessibilityRole="alert" className="p-4 text-sm text-danger-foreground">
          {gt`Sign-in did not finish. Try again.`}
        </Text>
      ) : null}
      {signOutFailed ? (
        <Text accessibilityRole="alert" className="p-4 text-sm text-danger-foreground">
          {gt`Sign-out did not finish. You can also sign out in Robo Auth.`}
        </Text>
      ) : null}
      {account.phase === "signed-in"
        ? report.hosts.map((host) => {
            const saved = savedConnectionsById[host.environmentId as EnvironmentId];
            return (
              <ListActionRow
                key={host.environmentId}
                icon="server.rack"
                label={host.label}
                description={stateLabel[host.state]}
                disabled={saved === undefined}
                onPress={() =>
                  navigation.navigate("SettingsEnvironmentDetail", {
                    environmentId: host.environmentId as EnvironmentId,
                  })
                }
              />
            );
          })
        : null}
      {account.phase === "signed-in" && report.source === "pin" && directory?.ref ? (
        <Text className="p-4 text-sm text-foreground-muted">
          {gt`The fleet directory did not answer, so this list is the installation's pinned hosts.`}
        </Text>
      ) : null}
      {account.phase === "signed-in" && report.phase === "failed" ? (
        <Text accessibilityRole="alert" className="p-4 text-sm text-danger-foreground">
          {gt`Some hosts did not connect. Saved connections on this device are unchanged.`}
        </Text>
      ) : null}
      {account.phase === "signed-in" ? (
        <ListActionRow
          icon="arrow.clockwise"
          label={gt`Reconnect hosts`}
          loading={attaching}
          onPress={requestFleetAttach}
        />
      ) : null}
    </SettingsSection>
  );
}
