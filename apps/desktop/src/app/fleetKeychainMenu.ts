import * as Electron from "electron";
import { msg } from "gt-i18n";

import { m } from "../i18n/messages.ts";
import {
  moveFleetSecretsOutOfKeychain,
  readFleetKeychainEnabled,
  writeFleetKeychainEnabled,
} from "./fleetKeychainMode.ts";

/** Restart through the normal quit, so the backends shut down cleanly first. */
function restart(): void {
  Electron.app.relaunch();
  Electron.app.quit();
}

async function turnOn(stateDir: string, appName: string): Promise<boolean> {
  const { response } = await Electron.dialog.showMessageBox({
    type: "question",
    message: m(msg("Use the macOS Keychain?")),
    detail: m(
      msg`${{ appName }} will restart and keep your saved hosts and Robo sign-in in your macOS Keychain. macOS will ask for permission, and may ask again after ${{ appName }} updates.`,
    ),
    buttons: [m(msg("Restart and Use Keychain")), m(msg("Cancel"))],
    defaultId: 0,
    cancelId: 1,
  });
  if (response !== 0) return false;
  // The next launch reads the mock-sealed secrets and reseals them under the keychain.
  writeFleetKeychainEnabled(stateDir, true);
  restart();
  return true;
}

async function turnOff(stateDir: string, appName: string): Promise<boolean> {
  const { response } = await Electron.dialog.showMessageBox({
    type: "question",
    message: m(msg("Stop using the macOS Keychain?")),
    detail: m(
      msg`${{ appName }} will move your saved hosts and Robo sign-in out of the Keychain and restart. macOS won't ask for permission again.`,
    ),
    buttons: [m(msg("Restart")), m(msg("Cancel"))],
    defaultId: 0,
    cancelId: 1,
  });
  if (response !== 0) return false;
  try {
    if (!Electron.safeStorage.isEncryptionAvailable()) throw new Error("Keychain unavailable.");
    moveFleetSecretsOutOfKeychain({
      stateDir,
      decrypt: (sealed) => Electron.safeStorage.decryptString(sealed),
    });
  } catch {
    const { response: anyway } = await Electron.dialog.showMessageBox({
      type: "warning",
      message: m(msg("Your saved data couldn't be read from the Keychain.")),
      detail: m(
        msg`If you stop using the Keychain anyway, ${{ appName }} restarts without your saved hosts and you'll need to sign into Robo again.`,
      ),
      buttons: [m(msg("Stop Using Keychain Anyway")), m(msg("Cancel"))],
      defaultId: 1,
      cancelId: 1,
    });
    if (anyway !== 0) return false;
  }
  writeFleetKeychainEnabled(stateDir, false);
  restart();
  return true;
}

/** The "Use macOS Keychain" item. Off unless the person turned it on. */
export function fleetKeychainMenuItem(
  stateDir: string,
  appName: string,
): Electron.MenuItemConstructorOptions {
  const enabled = readFleetKeychainEnabled(stateDir);
  return {
    label: m(msg("Use macOS Keychain")),
    type: "checkbox",
    checked: enabled,
    click: (item) => {
      // Electron flips the checkbox before this runs. It stays as it was unless the switch happens.
      item.checked = enabled;
      void (enabled ? turnOff(stateDir, appName) : turnOn(stateDir, appName)).catch(() => {
        Electron.dialog.showErrorBox(appName, m(msg("The Keychain setting couldn't be changed.")));
      });
    },
  };
}

/**
 * With the keychain on, macOS may refuse access (a denied or dismissed prompt). Then nothing can
 * be saved, so say so instead of letting saves fail without a word.
 */
export async function warnIfFleetKeychainUnavailable(
  stateDir: string,
  appName: string,
): Promise<void> {
  if (!readFleetKeychainEnabled(stateDir) || Electron.safeStorage.isEncryptionAvailable()) return;
  const { response } = await Electron.dialog.showMessageBox({
    type: "warning",
    message: m(msg`${{ appName }} can't use the macOS Keychain.`),
    detail: m(
      msg`Without it, ${{ appName }} can't save your hosts or Robo sign-in. Allow access when macOS asks, or stop using the Keychain.`,
    ),
    buttons: [m(msg("Stop Using Keychain")), m(msg("Not Now"))],
    defaultId: 0,
    cancelId: 1,
  });
  if (response !== 0) return;
  writeFleetKeychainEnabled(stateDir, false);
  restart();
}
