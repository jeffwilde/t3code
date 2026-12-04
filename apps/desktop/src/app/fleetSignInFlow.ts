import * as Electron from "electron";

import { attachMissingFleetHosts } from "./fleetAutoAttach.ts";
import { fleetRoboConfig } from "./fleetClientBootstrap.ts";
import {
  fleetSecretStore,
  forgetFleetRoboSignIn,
  restoreFleetIdentity,
  startFleetRoboSignIn,
} from "./fleetRoboSignIn.ts";
import { currentFleetIdentity } from "./fleetRoboSession.ts";

/** Open the system browser. A capture file is for tests and receives only the authorization URL. */
export async function openFleetAuthBrowser(url: string): Promise<boolean> {
  const capture = process.env.T3CODE_FLEET_AUTH_URL_FILE;
  if (capture) {
    const fs = await import("node:fs/promises");
    await fs.writeFile(capture, url, { mode: 0o600 });
  }
  await Electron.shell.openExternal(url);
  return true;
}

/**
 * Report whether this app already has a verified Robo identity.
 * This does not refresh tokens. Startup refresh stays in one place so two
 * callers cannot rotate the same refresh token.
 */
export async function fleetSessionSignedIn(stateDir: string): Promise<boolean> {
  if (currentFleetIdentity(Date.now()) !== null) return true;
  const config = fleetRoboConfig();
  if (config === null) return false;
  const store = await fleetSecretStore(stateDir);
  const restored = await restoreFleetIdentity({
    store,
    nowMs: Date.now(),
    audience: config.audience,
  });
  return restored !== null;
}

/** Browser sign-in, then attach hosts that are not already saved. */
export async function signInAndAttachFleet(input: {
  readonly stateDir: string;
  readonly homeDirectory: string;
  readonly platform: NodeJS.Platform;
  readonly userId: number | undefined;
  readonly openBrowser?: (url: string) => Promise<boolean>;
}): Promise<boolean> {
  if (fleetRoboConfig() === null) return false;
  const store = await fleetSecretStore(input.stateDir);
  try {
    await startFleetRoboSignIn({
      openBrowser: input.openBrowser ?? openFleetAuthBrowser,
      store,
      timeoutMs: 30 * 60 * 1000,
    });
  } catch {
    return false;
  }
  await attachMissingFleetHosts({
    store,
    stateDir: input.stateDir,
    homeDirectory: input.homeDirectory,
    platform: input.platform,
    userId: input.userId,
  }).catch(() => undefined);
  return currentFleetIdentity(Date.now()) !== null;
}

/** Sign out of Robo on this app. Saved hosts and conversations stay. */
export async function signOutOfFleet(stateDir: string): Promise<void> {
  await forgetFleetRoboSignIn(await fleetSecretStore(stateDir));
}
