import { requireNativeModule } from "expo";
import Constants from "expo-constants";
import { useGT } from "../../i18n/productCopy";
import { useEffect, useState } from "react";
import { Platform, Pressable, View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { SymbolView } from "../../components/ui/AppSymbol";
import { Button } from "../../components/ui/Button";
import {
  fleetAttachReport,
  noteFleetSignIn,
  requestFleetAttach,
  subscribeFleetAttach,
} from "./fleetAttachKick";

interface RoboAuthControls {
  roboSignedIn(): Promise<boolean>;
  roboSignIn(): Promise<void>;
  roboAccountName(): Promise<string | null>;
}

export function isFleetPrivateBuild(): boolean {
  return Constants.expoConfig?.extra?.fleetPrivate === true;
}

/**
 * First-class Robo sign-in. It does not block the rest of the app.
 * `onConnectComputer` reveals the existing local pairing path, closed until asked.
 */
export function FleetSignInOffer(props: { readonly onConnectComputer?: () => void }) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState<string | null>(null);
  const [report, setReport] = useState(fleetAttachReport());
  const [phase, setPhase] = useState<"checking" | "signed-out" | "signing-in" | "ready" | "failed">(
    "checking",
  );

  useEffect(() => subscribeFleetAttach(setReport), []);

  useEffect(() => {
    if (Platform.OS !== "android") {
      setPhase("signed-out");
      return;
    }
    let stopped = false;
    const native = requireNativeModule<RoboAuthControls>("T3NativeControls");
    void native
      .roboSignedIn()
      .then(async (signedIn) => {
        if (stopped) return;
        if (!signedIn) {
          setPhase("signed-out");
          return;
        }
        const accountName = await native.roboAccountName().catch(() => null);
        if (stopped) return;
        setName(accountName);
        setPhase("ready");
      })
      .catch(() => {
        if (!stopped) setPhase("signed-out");
      });
    return () => {
      stopped = true;
    };
  }, []);

  const signIn = () => {
    if (Platform.OS !== "android") {
      setPhase("failed");
      return;
    }
    setPhase("signing-in");
    void requireNativeModule<RoboAuthControls>("T3NativeControls")
      .roboSignIn()
      .then(async () => {
        const accountName = await requireNativeModule<RoboAuthControls>("T3NativeControls")
          .roboAccountName()
          .catch(() => null);
        setName(accountName);
        setPhase("ready");
        noteFleetSignIn();
        requestFleetAttach();
      })
      .catch(() => {
        setPhase("failed");
      });
  };

  return (
    <View className="w-full gap-3">
      <Text className="text-sm leading-normal text-foreground-muted">
        {phase === "ready"
          ? name
            ? gt("Signed in as {name}", { name })
            : gt("Signed in")
          : phase === "signing-in"
            ? gt("Continue in Robo Auth. This app connects your computers after that.")
            : gt("Sign in with your Robo.ai account to access your RoboCode fleet.")}
      </Text>
      {phase === "ready" && report.offline.length > 0 ? (
        <Text className="text-sm leading-normal text-foreground-muted">
          {gt("Offline: {names}. This phone will retry.", { names: report.offline.join(", ") })}
        </Text>
      ) : phase === "ready" && report.phase === "attaching" ? (
        <Text className="text-sm leading-normal text-foreground-muted">
          {gt("Connecting your computers.")}
        </Text>
      ) : null}
      {phase === "ready" && report.phase === "failed" ? (
        <Text className="text-sm leading-normal text-foreground-muted">
          {gt("The computers did not connect. Connections on this device are still here.")}
        </Text>
      ) : null}
      {phase === "ready" && report.phase === "saved" && report.paired > 0 ? (
        <Text className="text-sm leading-normal text-foreground-muted">
          {gt("Connected the computers. Connections on this device stay here.")}
        </Text>
      ) : null}
      {phase === "failed" ? (
        <Text className="text-sm leading-normal text-danger-foreground">
          {gt("Sign-in did not finish. Try again.")}
        </Text>
      ) : null}
      {phase === "ready" ? null : (
        <Button
          label={phase === "signing-in" ? gt("Waiting for Robo Auth…") : gt("Sign in with Robo")}
          disabled={phase === "checking" || phase === "signing-in"}
          loading={phase === "signing-in"}
          tone="primary"
          onPress={signIn}
        />
      )}
      {props.onConnectComputer ? (
        <View className="mt-8">
          <Pressable
            accessibilityRole="button"
            onPress={() => setOpen((value) => !value)}
            className="min-h-[44px] flex-row items-center gap-1.5"
          >
            <SymbolView
              name={open ? "chevron.down" : "chevron.right"}
              size={14}
              tintColorClassName="accent-foreground-muted"
            />
            <Text className="text-sm text-foreground-muted">{gt("Connect a computer")}</Text>
          </Pressable>
          {open ? (
            <View className="gap-3 pl-5">
              <Text className="text-sm leading-normal text-foreground-muted">
                {gt(
                  "Pair with a computer on your network. Its agents show up here once it is connected.",
                )}
              </Text>
              <Button
                label={gt("Connect a computer")}
                tone="secondary"
                onPress={props.onConnectComputer}
              />
            </View>
          ) : null}
        </View>
      ) : null}
    </View>
  );
}
