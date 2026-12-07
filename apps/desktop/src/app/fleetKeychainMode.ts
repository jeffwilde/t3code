// @effect-diagnostics nodeBuiltinImport:off -- Read before Electron is ready, and by the menu.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import * as Option from "effect/Option";

import { resolveDesktopBaseDir, resolveDesktopStateDir } from "./DesktopStatePaths.ts";
import { mockStorageArgument } from "./fleetStorageCanary.ts";
import { encryptMockKeychainString } from "./mockKeychainCiphertext.ts";

/**
 * The fleet Mac build stays off the macOS login keychain unless the person turns on
 * "Use macOS Keychain" in the app menu. Off, it runs on Chromium's mock keychain: no prompt, and
 * secrets are sealed with a public key in owner-only files. The choice lives in this file in the
 * state directory and takes effect on the next launch.
 */
export const FLEET_KEYCHAIN_FILE = "fleet-keychain.json";

export function fleetKeychainPath(stateDir: string): string {
  return NodePath.join(stateDir, FLEET_KEYCHAIN_FILE);
}

/** True only when the file says so. Missing, unreadable or malformed means off. Never throws. */
export function readFleetKeychainEnabled(stateDir: string): boolean {
  try {
    const parsed: unknown = JSON.parse(NodeFS.readFileSync(fleetKeychainPath(stateDir), "utf8"));
    return (
      typeof parsed === "object" &&
      parsed !== null &&
      (parsed as { readonly useKeychain?: unknown }).useKeychain === true
    );
  } catch {
    return false;
  }
}

export function writeFleetKeychainEnabled(stateDir: string, enabled: boolean): void {
  NodeFS.mkdirSync(stateDir, { recursive: true, mode: 0o700 });
  const path = fleetKeychainPath(stateDir);
  const temporary = `${path}.${process.pid}.tmp`;
  NodeFS.writeFileSync(temporary, `${JSON.stringify({ useKeychain: enabled })}\n`, {
    mode: 0o600,
  });
  NodeFS.renameSync(temporary, path);
}

/** Whether this launch must add `--use-mock-keychain` before the app is ready. */
export function fleetNeedsMockKeychain(input: {
  readonly fleet: boolean;
  readonly platform: NodeJS.Platform;
  readonly keychainEnabled: boolean;
  readonly mockFlagPresent: boolean;
}): boolean {
  return (
    input.fleet && input.platform === "darwin" && !input.keychainEnabled && !input.mockFlagPresent
  );
}

/**
 * The pre-ready decision for this process. It runs before any Effect runtime exists, so it reads
 * the process directly and resolves the state directory the way DesktopEnvironment does.
 */
export function fleetLaunchNeedsMockKeychain(fleet: boolean): boolean {
  // oxlint-disable-next-line t3code/no-global-process-runtime -- Runs before Electron is ready and before any Effect runtime.
  const { env, platform, argv } = process;
  const t3Home = Option.fromUndefinedOr(env.T3CODE_HOME);
  const stateDir = resolveDesktopStateDir({
    baseDir: resolveDesktopBaseDir({
      homeDirectory: NodeOS.homedir(),
      joinPath: NodePath.join,
      t3Home,
    }),
    isDevelopment: (env.VITE_DEV_SERVER_URL ?? "") !== "",
    joinPath: NodePath.join,
    t3Home,
  });
  return fleetNeedsMockKeychain({
    fleet,
    platform,
    keychainEnabled: fleet && platform === "darwin" && readFleetKeychainEnabled(stateDir),
    mockFlagPresent: mockStorageArgument(argv) !== null,
  });
}

const CATALOG_FILE ="connection-catalog.json";
const ROBO_DIRECTORY = "fleet-robo";
const PRINTABLE = /^[\x20-\x7e]*$/;

/**
 * Before turning the keychain off: read every secret this app sealed with the keychain and
 * reseal it with the mock keychain's key, which the next launch reads natively. All secrets are
 * read first, so one that cannot be decrypted aborts the switch with nothing written.
 */
export function moveFleetSecretsOutOfKeychain(input: {
  readonly stateDir: string;
  readonly decrypt: (sealed: Buffer) => string;
}): { readonly moved: readonly string[] } {
  const writes: Array<{ readonly path: string; readonly contents: string | Buffer }> = [];

  const catalogPath = NodePath.join(input.stateDir, CATALOG_FILE);
  const catalogText = readIfPresent(catalogPath)?.toString("utf8");
  if (catalogText !== undefined && catalogText.trim() !== "") {
    const document = JSON.parse(catalogText) as {
      readonly version: number;
      readonly encryptedCatalog: string;
    };
    const plaintext = input.decrypt(Buffer.from(document.encryptedCatalog, "base64"));
    const encryptedCatalog = Buffer.from(encryptMockKeychainString(plaintext)).toString("base64");
    writes.push({
      path: catalogPath,
      contents: `${JSON.stringify({ ...document, encryptedCatalog })}\n`,
    });
  }

  const roboDirectory = NodePath.join(input.stateDir, ROBO_DIRECTORY);
  let names: string[] = [];
  try {
    names = NodeFS.readdirSync(roboDirectory).filter((name) => !name.endsWith(".tmp"));
  } catch {
    names = [];
  }
  for (const name of names) {
    const path = NodePath.join(roboDirectory, name);
    const sealed = readIfPresent(path);
    // Empty after sign-out, or left in plain text: nothing to move.
    if (sealed === undefined || PRINTABLE.test(sealed.toString("utf8"))) continue;
    writes.push({ path, contents: Buffer.from(encryptMockKeychainString(input.decrypt(sealed))) });
  }

  for (const write of writes) {
    const temporary = `${write.path}.${process.pid}.tmp`;
    NodeFS.writeFileSync(temporary, write.contents, { mode: 0o600 });
    NodeFS.renameSync(temporary, write.path);
  }
  return { moved: writes.map((write) => write.path) };
}

function readIfPresent(path: string): Buffer | undefined {
  try {
    return NodeFS.readFileSync(path);
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return undefined;
    throw error;
  }
}
