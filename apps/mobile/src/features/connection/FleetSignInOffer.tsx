import { noteFleetSignIn } from "@t3tools/shared/fleetAttach";
import type { FleetRoboConfig } from "@t3tools/shared/fleet/adapters/robo";
import { useGT } from "gt-react-native";
import { useRef, useState } from "react";
import { View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { requestFleetAttach, useFleetAttachReport } from "./fleetAttachKick";
import type { FleetEntry } from "../home/home-empty-state";
import { installationFleetAdapters } from "./fleetBootstrap";
import { isFleetBuild } from "./fleetBuild";

/** How this build's empty app is entered; null outside a fleet build. */
export function fleetEntry(): FleetEntry {
  if (!isFleetBuild()) return null;
  return installationFleetAdapters().robo === null ? "hosts" : "robo";
}
import { signInToRobo, useRoboAccount } from "./roboAccount";

/** The reason a Robo sign-in did not finish, as the sign-in reported it. */
export function roboFailureReason(error: unknown): string | null {
  const message = error instanceof Error ? error.message.trim() : "";
  return message.length > 0 ? message : null;
}

/** Robo sign-in, then attach every fleet host with the new account. */
export function useFleetSignIn(robo: FleetRoboConfig | null) {
  const [signingIn, setSigningIn] = useState(false);
  // null: no failure; "": a failure that gave no reason.
  const [failure, setFailure] = useState<string | null>(null);
  // A newer sign-in replaces an older one; only the newest may report.
  const attempt = useRef(0);
  const signIn = () => {
    if (robo === null) return;
    const id = ++attempt.current;
    setFailure(null);
    setSigningIn(true);
    signInToRobo(robo)
      .then(() => {
        noteFleetSignIn();
        requestFleetAttach();
      })
      .catch((error: unknown) => {
        if (id === attempt.current) setFailure(roboFailureReason(error) ?? "");
      })
      .finally(() => {
        if (id === attempt.current) setSigningIn(false);
      });
  };
  return { signIn, signingIn, failure };
}

/** The sentence under a sign-in that did not finish: its reason when it gave one. */
export function useRoboFailureText(failure: string | null): string | null {
  const gt = useGT();
  if (failure === null) return null;
  return failure.length > 0
    ? gt`Sign-in did not finish: ${{ reason: failure }}`
    : gt`Sign-in did not finish. Try again.`;
}

/**
 * The empty app's way in. A fleet build leads with the installation's Robo sign-in, which finds
 * and connects every host, and keeps adding one host by hand as the second choice. Without a Robo
 * owner identity, adding a host is the only choice.
 */
export function FleetSignInOffer(props: { readonly onAddHost?: () => void }) {
  const gt = useGT();
  const { robo } = installationFleetAdapters();
  const account = useRoboAccount();
  const report = useFleetAttachReport();
  const { signIn, signingIn, failure } = useFleetSignIn(robo);
  const failureText = useRoboFailureText(failure);
  const addHost = props.onAddHost;
  const offersSignIn = robo !== null && account.phase !== "unavailable";
  if (!offersSignIn || account.phase === "signed-in") {
    const attaching = offersSignIn && report.phase === "attaching";
    if (!attaching && !addHost) return null;
    return (
      <View className="mt-6 w-full gap-3">
        {attaching ? (
          <Text className="text-center text-sm text-foreground-muted">
            {gt`Connecting your fleet hosts.`}
          </Text>
        ) : null}
        {addHost ? (
          <Button fullWidth label={gt`Add host`} tone="primary" onPress={addHost} />
        ) : null}
      </View>
    );
  }
  return (
    <View className="mt-6 w-full gap-3">
      {/* Stays tappable while signing in: a new tap replaces an attempt left in the browser. */}
      <Button
        fullWidth
        label={gt`Sign in with Robo`}
        tone="primary"
        disabled={account.phase === "checking"}
        onPress={signIn}
      />
      {signingIn ? (
        <Text className="text-center text-sm leading-normal text-foreground-muted">
          {gt`Finish signing in, then come back. RoboCode connects your hosts after that.`}
        </Text>
      ) : null}
      {failureText !== null ? (
        <Text accessibilityRole="alert" className="text-center text-sm text-danger-foreground">
          {failureText}
        </Text>
      ) : null}
      {addHost ? (
        <Button fullWidth label={gt`Add a host by hand`} tone="text" onPress={addHost} />
      ) : null}
    </View>
  );
}
