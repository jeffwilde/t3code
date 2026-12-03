import type { FleetRoboConfig } from "@t3tools/shared/fleet/adapters/robo";
import { requireOptionalNativeModule } from "expo";
import { useSyncExternalStore } from "react";
import { Platform } from "react-native";

interface RoboAccountControls {
  roboAvailable(): boolean;
  roboSignedIn(audience: string): Promise<boolean>;
  roboSignIn(audience: string): Promise<void>;
  roboAccountName(audience: string): Promise<string | null>;
  roboAccessToken(audience: string): Promise<string>;
  roboSignOut(audience: string): Promise<void>;
}

function controls(): RoboAccountControls | null {
  if (Platform.OS !== "android") return null;
  const module = requireOptionalNativeModule<RoboAccountControls>("T3NativeControls");
  try {
    return module?.roboAvailable() === true ? module : null;
  } catch {
    return null;
  }
}

export type RoboAccountPhase = "checking" | "unavailable" | "signed-out" | "signed-in";

export interface RoboAccountState {
  readonly phase: RoboAccountPhase;
  readonly name: string | null;
}

let state: RoboAccountState = { phase: "checking", name: null };
const listeners = new Set<() => void>();

function publish(next: RoboAccountState): void {
  state = next;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function roboAccountState(): RoboAccountState {
  return state;
}

export function useRoboAccount(): RoboAccountState {
  return useSyncExternalStore(subscribe, roboAccountState, roboAccountState);
}

/** Ask the authenticator whether this device has a Robo account, and publish the answer. */
export async function refreshRoboAccount(config: FleetRoboConfig): Promise<RoboAccountState> {
  const native = controls();
  if (native === null) {
    publish({ phase: "unavailable", name: null });
    return state;
  }
  try {
    const signedIn = await native.roboSignedIn(config.audience);
    const name = signedIn ? await native.roboAccountName(config.audience).catch(() => null) : null;
    publish({ phase: signedIn ? "signed-in" : "signed-out", name });
  } catch {
    publish({ phase: "signed-out", name: null });
  }
  return state;
}

/** Shows the Robo Auth sign-in. Rejects when it did not finish. */
export async function signInToRobo(config: FleetRoboConfig): Promise<void> {
  const native = controls();
  if (native === null) throw new Error("Robo sign-in is not available in this build.");
  await native.roboSignIn(config.audience);
  await refreshRoboAccount(config);
}

/** Removes the Robo account from this device. Saved hosts and conversations stay. */
export async function signOutOfRobo(config: FleetRoboConfig): Promise<void> {
  const native = controls();
  if (native === null) return;
  await native.roboSignOut(config.audience);
  await refreshRoboAccount(config);
}

/** An access token for the installation's audience, or null when there is no usable account. */
export async function roboAccessToken(config: FleetRoboConfig): Promise<string | null> {
  const native = controls();
  if (native === null) return null;
  try {
    const token = await native.roboAccessToken(config.audience);
    return token.length >= 20 && !/\s/.test(token) ? token : null;
  } catch {
    return null;
  }
}
