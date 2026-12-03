import { noteFleetSignIn } from "@t3tools/shared/fleetAttach";
import type { FleetRoboConfig } from "@t3tools/shared/fleet/adapters/robo";
import { useGT } from "gt-react-native";
import { useState } from "react";
import { View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { requestFleetAttach, useFleetAttachReport } from "./fleetAttachKick";
import { installationFleetAdapters } from "./fleetBootstrap";
import { signInToRobo, useRoboAccount } from "./roboAccount";

/** Robo sign-in, then attach every fleet host with the new account. */
export function useFleetSignIn(robo: FleetRoboConfig | null) {
  const [signingIn, setSigningIn] = useState(false);
  const [failed, setFailed] = useState(false);
  const signIn = () => {
    if (robo === null) return;
    setFailed(false);
    setSigningIn(true);
    signInToRobo(robo)
      .then(() => {
        noteFleetSignIn();
        requestFleetAttach();
      })
      .catch(() => setFailed(true))
      .finally(() => setSigningIn(false));
  };
  return { signIn, signingIn, failed };
}

/**
 * The installation's owner sign-in, where an empty app would otherwise only offer to add an
 * environment by hand. Shown only when the bootstrap names a Robo owner identity.
 */
export function FleetSignInOffer() {
  const gt = useGT();
  const { robo } = installationFleetAdapters();
  const account = useRoboAccount();
  const report = useFleetAttachReport();
  const { signIn, signingIn, failed } = useFleetSignIn(robo);
  if (robo === null || account.phase === "unavailable") return null;
  if (account.phase === "signed-in") {
    return report.phase === "attaching" ? (
      <Text className="mt-4 text-center text-sm text-foreground-muted">
        {gt`Connecting your fleet hosts.`}
      </Text>
    ) : null;
  }
  return (
    <View className="mt-6 w-full gap-3">
      <Text className="text-center text-sm leading-normal text-foreground-muted">
        {signingIn
          ? gt`Continue in Robo Auth. This app connects your hosts after that.`
          : gt`Sign in with your Robo account to connect every host in your fleet.`}
      </Text>
      {failed ? (
        <Text accessibilityRole="alert" className="text-center text-sm text-danger-foreground">
          {gt`Sign-in did not finish. Try again.`}
        </Text>
      ) : null}
      <Button
        label={gt`Sign in with Robo`}
        tone="primary"
        disabled={account.phase === "checking" || signingIn}
        loading={signingIn}
        onPress={signIn}
      />
    </View>
  );
}
