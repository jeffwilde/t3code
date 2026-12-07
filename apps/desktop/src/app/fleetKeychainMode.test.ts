// @effect-diagnostics nodeBuiltinImport:off -- Exercises the pre-ready file helpers on a temporary directory.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { assert, it } from "@effect/vitest";

import {
  fleetKeychainPath,
  fleetNeedsMockKeychain,
  moveFleetSecretsOutOfKeychain,
  readFleetKeychainEnabled,
  writeFleetKeychainEnabled,
} from "./fleetKeychainMode.ts";
import { decryptMockKeychainString, encryptMockKeychainString } from "./mockKeychainCiphertext.ts";

const tempStateDir = () => NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "fleet-keychain-"));

// Stands in for the real keychain: binary, like real ciphertext, and not the mock key.
const keychainSeal = (value: string) => Buffer.concat([Buffer.from([0x00, 0x4b, 0x43]), Buffer.from(value)]);
const keychainOpen = (sealed: Buffer) => {
  if (sealed[0] !== 0x00 || sealed[1] !== 0x4b || sealed[2] !== 0x43) throw new Error("not keychain ciphertext");
  return sealed.subarray(3).toString("utf8");
};

it("is off unless the file turns it on", () => {
  const stateDir = tempStateDir();
  assert.isFalse(readFleetKeychainEnabled(stateDir));
  NodeFS.writeFileSync(fleetKeychainPath(stateDir), "not json");
  assert.isFalse(readFleetKeychainEnabled(stateDir));
  NodeFS.writeFileSync(fleetKeychainPath(stateDir), '{"useKeychain":"yes"}');
  assert.isFalse(readFleetKeychainEnabled(stateDir));
  writeFleetKeychainEnabled(stateDir, true);
  assert.isTrue(readFleetKeychainEnabled(stateDir));
  writeFleetKeychainEnabled(stateDir, false);
  assert.isFalse(readFleetKeychainEnabled(stateDir));
  assert.strictEqual(NodeFS.statSync(fleetKeychainPath(stateDir)).mode & 0o777, 0o600);
});

it("adds the mock keychain only for a fleet Mac launch with the keychain off", () => {
  const base = { fleet: true, platform: "darwin" as const, keychainEnabled: false };
  assert.isTrue(fleetNeedsMockKeychain({ ...base, mockFlagPresent: false }));
  assert.isFalse(fleetNeedsMockKeychain({ ...base, mockFlagPresent: true }));
  assert.isFalse(fleetNeedsMockKeychain({ ...base, keychainEnabled: true, mockFlagPresent: false }));
  assert.isFalse(fleetNeedsMockKeychain({ ...base, fleet: false, mockFlagPresent: false }));
  assert.isFalse(fleetNeedsMockKeychain({ ...base, platform: "linux", mockFlagPresent: false }));
});

it("seals values the mock keychain reads back", () => {
  for (const value of ["", "token", '{"hosts":["mack","p1"]}', "é".repeat(100)]) {
    assert.strictEqual(decryptMockKeychainString(encryptMockKeychainString(value)), value);
  }
});

it("moves the catalog and Robo tokens out of the keychain", () => {
  const stateDir = tempStateDir();
  const catalog = '{"schemaVersion":1,"environments":["mack","macked","apex","p1"]}';
  NodeFS.writeFileSync(
    NodePath.join(stateDir, "connection-catalog.json"),
    `${JSON.stringify({ version: 1, encryptedCatalog: keychainSeal(catalog).toString("base64") })}\n`,
  );
  const robo = NodePath.join(stateDir, "fleet-robo");
  NodeFS.mkdirSync(robo);
  NodeFS.writeFileSync(NodePath.join(robo, "fleet-robo-access"), keychainSeal("access-token"));
  NodeFS.writeFileSync(NodePath.join(robo, "fleet-robo-refresh"), "plain-refresh");
  NodeFS.writeFileSync(NodePath.join(robo, "fleet-robo-identity"), "");

  const { moved } = moveFleetSecretsOutOfKeychain({ stateDir, decrypt: keychainOpen });
  assert.strictEqual(moved.length, 2);

  const document = JSON.parse(
    NodeFS.readFileSync(NodePath.join(stateDir, "connection-catalog.json"), "utf8"),
  );
  assert.strictEqual(document.version, 1);
  assert.strictEqual(
    decryptMockKeychainString(Buffer.from(document.encryptedCatalog, "base64")),
    catalog,
  );
  assert.strictEqual(
    decryptMockKeychainString(NodeFS.readFileSync(NodePath.join(robo, "fleet-robo-access"))),
    "access-token",
  );
  assert.strictEqual(
    NodeFS.readFileSync(NodePath.join(robo, "fleet-robo-refresh"), "utf8"),
    "plain-refresh",
  );
  assert.strictEqual(NodeFS.readFileSync(NodePath.join(robo, "fleet-robo-identity"), "utf8"), "");
});

it("writes nothing when one secret cannot be read", () => {
  const stateDir = tempStateDir();
  const catalogPath = NodePath.join(stateDir, "connection-catalog.json");
  const catalogDocument = `${JSON.stringify({
    version: 1,
    encryptedCatalog: keychainSeal("{}").toString("base64"),
  })}\n`;
  NodeFS.writeFileSync(catalogPath, catalogDocument);
  const robo = NodePath.join(stateDir, "fleet-robo");
  NodeFS.mkdirSync(robo);
  const unreadable = Buffer.from([0x76, 0x31, 0x30, 0x00, 0xff, 0x80]);
  NodeFS.writeFileSync(NodePath.join(robo, "fleet-robo-access"), unreadable);

  assert.throws(() => moveFleetSecretsOutOfKeychain({ stateDir, decrypt: keychainOpen }));
  assert.strictEqual(NodeFS.readFileSync(catalogPath, "utf8"), catalogDocument);
  assert.deepStrictEqual(NodeFS.readFileSync(NodePath.join(robo, "fleet-robo-access")), unreadable);
});

it("has nothing to move on a fresh install", () => {
  assert.deepStrictEqual(
    moveFleetSecretsOutOfKeychain({ stateDir: tempStateDir(), decrypt: keychainOpen }).moved,
    [],
  );
});
