import { compareHostNames } from "@t3tools/client-runtime/fleet";
import { useGT } from "gt-react-native";
import { ScreenScrollView as ScrollView } from "../../components/ui/ScreenScrollView";
import { useNavigation } from "@react-navigation/native";
import { useAtomValue } from "@effect/atom-react";
import { managedRelaySessionAtom } from "@t3tools/client-runtime/relay";
import type { EnvironmentId } from "@t3tools/contracts";
import { useRef, useState } from "react";
import { RefreshControl } from "../../components/ui/RefreshControl";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { SettingsScreen } from "./components/SettingsScreen";
import { SettingsSection } from "./components/SettingsSection";
import { FleetAccountSection } from "./FleetAccountSection";
import { useFleetOperationStarter } from "./FleetOperations";
import { CloudEnvironmentRows } from "../connection/CloudEnvironmentRows";
import { LocalEnvironmentList } from "../connection/LocalEnvironmentList";
import { splitEnvironmentSections } from "../connection/environmentSections";
import { requestFleetAttach, useFleetAttachReport } from "../connection/fleetAttachKick";
import { isFleetBuild } from "../connection/fleetBuild";
import { useFleet } from "../connection/useFleetView";
import { useUniwindTheme } from "../../lib/useUniwindTheme";
import { useRemoteConnections } from "../../state/use-remote-environment-registry";
import { relayEnvironmentDiscovery } from "../../state/relay";
import { useAtomCommand } from "../../state/use-atom-command";
import {
  applyShowcaseLocalEnvironmentDisplayUrls,
  resolveShowcaseEnvironmentUpdateDisplayUrl,
  SHOWCASE_AVAILABLE_CLOUD_ENVIRONMENTS,
  SHOWCASE_CONNECTED_CLOUD_ENVIRONMENTS,
} from "../showcase/showcaseEnvironmentRows";

const SHOWCASE_ENABLED = process.env.EXPO_PUBLIC_SHOWCASE === "1";

export function SettingsEnvironmentsRouteScreen() {
  const gt = useGT();
  const {
    connectedEnvironments,
    onReconnectEnvironment,
    onRemoveEnvironmentPress,
    onSetEnvironmentEnabled,
    onUpdateEnvironment,
  } = useRemoteConnections();
  const navigation = useNavigation();
  const insets = useSafeAreaInsets();
  const environmentSections = splitEnvironmentSections({
    connectedEnvironments,
    cloudEnvironments: null,
  });
  const fleet = useFleet();
  const operations = useFleetOperationStarter(fleet.coordinator);
  // A host the Robo account already lists is not listed again as a saved connection.
  const roboHosts = new Set(useFleetAttachReport().hosts.map((host) => host.environmentId));
  const localEnvironments = (
    SHOWCASE_ENABLED
      ? applyShowcaseLocalEnvironmentDisplayUrls(environmentSections.localEnvironments)
      : environmentSections.localEnvironments
  )
    .filter((environment) => !roboHosts.has(environment.environmentId))
    // One host order everywhere: alphabetical (apex, mack, macked, p1).
    .sort((left, right) => compareHostNames(left.environmentLabel, right.environmentLabel));
  const connectedCloudEnvironments = SHOWCASE_ENABLED
    ? SHOWCASE_CONNECTED_CLOUD_ENVIRONMENTS
    : environmentSections.connectedCloudEnvironments;
  const headerIconColor = useUniwindTheme()["--color-icon"];
  const relaySession = useAtomValue(managedRelaySessionAtom);
  const refreshRelayEnvironments = useAtomCommand(
    relayEnvironmentDiscovery.refresh,
    "relay environment refresh",
  );
  const [isRefreshingCloud, setIsRefreshingCloud] = useState(false);
  const cloudRefreshPendingRef = useRef(false);
  async function refreshCloudEnvironments() {
    if (!relaySession || cloudRefreshPendingRef.current) return;
    cloudRefreshPendingRef.current = true;
    setIsRefreshingCloud(true);
    await refreshRelayEnvironments();
    cloudRefreshPendingRef.current = false;
    setIsRefreshingCloud(false);
  }

  const refreshHosts = () => {
    requestFleetAttach();
    fleet.refresh();
    void refreshCloudEnvironments();
  };

  const openEnvironment = (environmentId: EnvironmentId) => {
    navigation.navigate("SettingsEnvironmentDetail", { environmentId });
  };
  const handleUpdateEnvironment = (
    environmentId: EnvironmentId,
    updates: { readonly label: string; readonly displayUrl: string },
  ) => {
    if (!SHOWCASE_ENABLED) return onUpdateEnvironment(environmentId, updates);
    const actualEnvironment = environmentSections.localEnvironments.find(
      (environment) => environment.environmentId === environmentId,
    );
    const presentedEnvironment = localEnvironments.find(
      (environment) => environment.environmentId === environmentId,
    );
    return onUpdateEnvironment(environmentId, {
      ...updates,
      displayUrl:
        actualEnvironment && presentedEnvironment
          ? resolveShowcaseEnvironmentUpdateDisplayUrl({
              actualDisplayUrl: actualEnvironment.displayUrl,
              presentedDisplayUrl: presentedEnvironment.displayUrl,
              submittedDisplayUrl: updates.displayUrl,
            })
          : updates.displayUrl,
    });
  };

  return (
    <SettingsScreen
      title={isFleetBuild() ? gt`Robo account & hosts` : gt`Environments`}
      refresh={
        relaySession
          ? {
              accessibilityLabel: gt`Refresh cloud environments`,
              disabled: isRefreshingCloud,
              onPress: () => void refreshCloudEnvironments(),
            }
          : undefined
      }
      actions={
        // Fleet builds add a host from the list itself.
        isFleetBuild()
          ? []
          : [
              {
                accessibilityLabel: gt`Add environment`,
                icon: "plus",
                tintColor: headerIconColor,
                onPress: () => navigation.navigate("SettingsEnvironmentNew"),
              },
            ]
      }
    >
      <ScrollView
        alwaysBounceVertical
        contentInsetAdjustmentBehavior="automatic"
        showsVerticalScrollIndicator={false}
        className="flex-1"
        contentContainerClassName="px-5 pt-4"
        contentContainerStyle={{
          paddingBottom: Math.max(insets.bottom, 18) + 18,
        }}
        refreshControl={
          relaySession || isFleetBuild() ? (
            <RefreshControl
              refreshing={isRefreshingCloud || (fleet.loading && fleet.view !== null)}
              onRefresh={refreshHosts}
            />
          ) : undefined
        }
      >
        <FleetAccountSection fleet={fleet} operations={operations} />
        {/* Its empty state would claim nothing is connected while saved T3 Connect rows are listed below. */}
        {isFleetBuild() ? (
          // The Robo account lists the hosts; only other saved connections show here.
          localEnvironments.length > 0 ? (
            <SettingsSection title={gt`Other saved hosts`}>
              <LocalEnvironmentList
                environments={localEnvironments}
                expandedId={null}
                onToggle={openEnvironment}
                opensDetails
                onReconnect={onReconnectEnvironment}
                onRemove={onRemoveEnvironmentPress}
                onSetEnabled={onSetEnvironmentEnabled}
                onUpdate={handleUpdateEnvironment}
              />
            </SettingsSection>
          ) : null
        ) : localEnvironments.length > 0 || connectedCloudEnvironments.length === 0 ? (
          <LocalEnvironmentList
            environments={localEnvironments}
            expandedId={null}
            onToggle={openEnvironment}
            opensDetails
            onReconnect={onReconnectEnvironment}
            onRemove={onRemoveEnvironmentPress}
            onSetEnabled={onSetEnvironmentEnabled}
            onUpdate={handleUpdateEnvironment}
          />
        ) : null}

        {/* Keep connected relays visible and removable without cloud config or sign-in; this component gates discovery. */}
        <CloudEnvironmentRows
          connectedCloudEnvironments={connectedCloudEnvironments}
          onOpenEnvironment={openEnvironment}
          onSetEnvironmentEnabled={onSetEnvironmentEnabled}
          onRemoveEnvironment={onRemoveEnvironmentPress}
          {...(SHOWCASE_ENABLED
            ? {
                showcaseAvailableEnvironments: SHOWCASE_AVAILABLE_CLOUD_ENVIRONMENTS,
                showcaseSignedIn: true,
              }
            : {})}
        />
      </ScrollView>
    </SettingsScreen>
  );
}
