import type { EnvironmentId } from "@t3tools/contracts";
import { requireNativeModule } from "expo";
import { useGT } from "../../i18n/productCopy";
import { useNavigation } from "@react-navigation/native";
import { useEffect, useState } from "react";
import { Platform, View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import * as Dialog from "../../components/ui/Dialog";
import {
  fleetAttachReport,
  cancelFleetAttach,
  noteFleetSignIn,
  requestFleetAttach,
  subscribeFleetAttach,
  type FleetAttachReport,
} from "../connection/fleetAttachKick";
import { useRemoteEnvironmentRuntime, useSavedRemoteConnections } from "../../state/use-remote-environment-registry";
import { SettingsRow } from "./components/SettingsRow";
import { SettingsScreen } from "./components/SettingsScreen";
import { SettingsSection } from "./components/SettingsSection";

interface RoboAccountControls {
  roboSignedIn(): Promise<boolean>;
  roboSignIn(): Promise<void>;
  roboSignOut(): Promise<void>;
  roboAccountName(): Promise<string | null>;
}

interface RoboAccountState {
  readonly ready: boolean;
  readonly signedIn: boolean;
  readonly name: string | null;
}

function controls(): RoboAccountControls {
  return requireNativeModule<RoboAccountControls>("T3NativeControls");
}

/** Same status line the T3 Account row uses: Checking, Sign in, or the account name. */
export function useRoboAccountStatus(enabled = true): RoboAccountState & {
  readonly label: string;
  readonly reload: () => void;
} {
  const gt = useGT();
  const [generation, setGeneration] = useState(0);
  const [state, setState] = useState<RoboAccountState>({
    ready: !enabled,
    signedIn: false,
    name: null,
  });

  useEffect(() => {
    if (!enabled || Platform.OS !== "android") {
      setState({ ready: true, signedIn: false, name: null });
      return;
    }
    let stopped = false;
    void controls()
      .roboSignedIn()
      .then(async (signedIn) => {
        if (stopped) return;
        const name = signedIn ? await controls().roboAccountName() : null;
        if (stopped) return;
        setState({ ready: true, signedIn, name });
      })
      .catch(() => {
        if (!stopped) setState({ ready: true, signedIn: false, name: null });
      });
    return () => {
      stopped = true;
    };
  }, [enabled, generation]);

  const label = !state.ready
    ? gt("Checking")
    : !state.signedIn
      ? gt("Sign in")
      : (state.name ?? gt("Signed in"));
  return { ...state, label, reload: () => setGeneration((current) => current + 1) };
}

function attachDetail(
  report: FleetAttachReport,
  gt: (text: string, variables?: Record<string, string>) => string,
): string | null {
  if (report.offline.length > 0) {
    return gt("Offline: {names}. This phone will retry.", {
      names: report.offline.join(", "),
    });
  }
  if (report.phase === "attaching") return gt("Connecting your computers.");
  if (report.phase === "failed") {
    return gt("The computers did not connect. Connections on this device are still here.");
  }
  if (report.phase === "saved" && report.paired > 0) {
    return gt("Connected the computers. Connections on this device stay here.");
  }
  return null;
}

function ComputerRow(props: { readonly environmentId: EnvironmentId; readonly label: string }) {
  const gt = useGT();
  const runtime = useRemoteEnvironmentRuntime(props.environmentId);
  const connected = runtime?.connectionState === "connected";
  return (
    <SettingsRow
      icon="desktopcomputer"
      label={props.label}
      value={connected ? gt("Connected") : gt("Not connected")}
    />
  );
}

/**
 * Fleet account page. It follows the T3 Account screen: sign-in until the
 * account exists, then the linked computers, and sign-out returns to Settings.
 * Signing out does not remove connections stored on this phone.
 */
export function FleetRoboAccountScreen() {
  const gt = useGT();
  const navigation = useNavigation();
  const account = useRoboAccountStatus();
  const { savedConnectionsById } = useSavedRemoteConnections();
  const [hasBeenSignedIn, setHasBeenSignedIn] = useState(false);
  const [signingIn, setSigningIn] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [report, setReport] = useState(fleetAttachReport());
  const signedIn = account.signedIn || hasBeenSignedIn;

  useEffect(() => subscribeFleetAttach(setReport), []);

  if (account.signedIn && !hasBeenSignedIn) setHasBeenSignedIn(true);

  useEffect(() => {
    if (hasBeenSignedIn && account.ready && !account.signedIn && !signingIn) {
      navigation.goBack();
    }
  }, [account.ready, account.signedIn, hasBeenSignedIn, navigation, signingIn]);

  const signIn = () => {
    setFailure(null);
    setSigningIn(true);
    void controls()
      .roboSignIn()
      .then(() => {
        setSigningIn(false);
        setHasBeenSignedIn(true);
        account.reload();
        noteFleetSignIn();
        requestFleetAttach();
      })
      .catch(() => {
        setSigningIn(false);
        setFailure(gt("Sign-in did not finish. Try again."));
      });
  };

  const signOut = () => {
    Dialog.confirm({
      title: gt("Sign out?"),
      message: gt(
        "This removes the Robo account from this phone. Connections on this device are not changed.",
      ),
      confirmText: gt("Sign out"),
      destructive: true,
      onConfirm: () => {
        cancelFleetAttach();
        void controls()
          .roboSignOut()
          .then(() => {
            account.reload();
          })
          .catch(() => {
            setFailure(gt("Sign-out did not finish. You can also sign out in Robo Auth."));
          });
      },
    });
  };

  const computers = Object.values(savedConnectionsById);
  const detail = signedIn ? (failure ?? attachDetail(report, gt)) : failure;

  return (
    <SettingsScreen title={gt("Robo account")}>
      <View className="gap-4 px-5 pt-4">
        {detail ? <Text className="text-sm leading-normal text-foreground-muted">{detail}</Text> : null}
        {signedIn ? (
          <>
            <SettingsSection title={gt("Account")}>
              <SettingsRow
                icon="person.crop.circle"
                label={account.name ?? gt("Signed in")}
                value={gt("Robo.ai")}
              />
            </SettingsSection>
            <SettingsSection title={gt("Computers")}>
              {computers.length > 0 ? (
                computers.map((connection) => (
                  <ComputerRow
                    key={connection.environmentId}
                    environmentId={connection.environmentId}
                    label={connection.environmentLabel}
                  />
                ))
              ) : (
                <SettingsRow
                  icon="desktopcomputer"
                  label={gt("No computers connected")}
                  value={gt("Sign-in connects the computers that already hold your conversations.")}
                />
              )}
            </SettingsSection>
            <Button
              label={gt("Reconnect computers")}
              tone="secondary"
              disabled={report.phase === "attaching"}
              loading={report.phase === "attaching"}
              onPress={() => requestFleetAttach()}
            />
            <SettingsSection>
              <SettingsRow icon="person.crop.circle" label={gt("Sign out")} onPress={signOut} />
            </SettingsSection>
            <Text className="text-sm leading-normal text-foreground-muted">
              {gt("Connections on this device are managed in Settings.")}
            </Text>
          </>
        ) : (
          <>
            <Text className="text-sm leading-normal text-foreground-muted">
              {gt("Sign in with your Robo.ai account to access your RoboCode fleet.")}
            </Text>
            <Button
              label={signingIn ? gt("Waiting for Robo Auth…") : gt("Sign in with Robo")}
              tone="primary"
              disabled={!account.ready || signingIn || Platform.OS !== "android"}
              loading={signingIn || !account.ready}
              onPress={signIn}
            />
          </>
        )}
      </View>
    </SettingsScreen>
  );
}
