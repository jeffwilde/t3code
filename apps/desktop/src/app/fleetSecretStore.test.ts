// @effect-diagnostics nodeBuiltinImport:off -- Exercises the token files on disk.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { expect, it, vi } from "vite-plus/test";

const storage = vi.hoisted(() => ({ available: true, sealed: 0 }));
// Like Chromium's OSCrypt on macOS: ciphertext is "v10" and binary, a wrong key fails, and data
// without the prefix is handed back unchanged as a value from before encryption.
const SEAL = Buffer.from([0x76, 0x31, 0x30, 0x00]);
vi.mock("electron", () => ({
  safeStorage: {
    isEncryptionAvailable: () => storage.available,
    encryptString: (value: string) => {
      storage.sealed += 1;
      return Buffer.concat([SEAL, Buffer.from(value)]);
    },
    decryptString: (value: Buffer) => {
      if (value.subarray(0, SEAL.length).equals(SEAL)) {
        return value.subarray(SEAL.length).toString("utf8");
      }
      if (value.subarray(0, 3).toString() === "v10") throw new Error("wrong key");
      return value.toString("utf8");
    },
  },
}));

import { fileFleetSecretStore, fleetSecretStore } from "./fleetRoboSignIn.ts";

async function stateDir() {
  return NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "t3-fleet-secrets-"));
}
const onDisk = (dir: string, name: string) =>
  NodeFSP.readFile(NodePath.join(dir, "fleet-robo", name));
const sealedAs = (value: string) => Buffer.concat([SEAL, Buffer.from(value)]);

it("seals Robo tokens, and seals a plain-text token an older build left on first read", async () => {
  storage.available = true;
  const dir = await stateDir();
  try {
    await (await fileFleetSecretStore(dir)).put("fleet-robo-refresh", "refresh-token-from-before");
    const store = await fleetSecretStore(dir);

    expect(await store.get("fleet-robo-refresh")).toBe("refresh-token-from-before");
    expect(await onDisk(dir, "fleet-robo-refresh")).toEqual(sealedAs("refresh-token-from-before"));
    await store.put("fleet-robo-access", "new-access-token");
    expect(await onDisk(dir, "fleet-robo-access")).toEqual(sealedAs("new-access-token"));
    expect(await store.get("fleet-robo-access")).toBe("new-access-token");

    await NodeFSP.writeFile(
      NodePath.join(dir, "fleet-robo", "fleet-robo-identity"),
      Buffer.concat([Buffer.from("v10"), Buffer.from([255, 7, 0])]),
    );
    expect(await store.get("fleet-robo-identity")).toBeNull();
    expect(await store.get("missing")).toBeNull();
  } finally {
    await NodeFSP.rm(dir, { recursive: true, force: true });
  }
});

it("keeps the owner-only files where the platform has no protected store", async () => {
  storage.available = false;
  const dir = await stateDir();
  try {
    const store = await fleetSecretStore(dir);
    await store.put("fleet-robo-access", "token");
    expect((await onDisk(dir, "fleet-robo-access")).toString()).toBe("token");
  } finally {
    await NodeFSP.rm(dir, { recursive: true, force: true });
  }
});

it("seals a plain-text refresh token once, though the keychain would read it back as is", async () => {
  storage.available = true;
  const dir = await stateDir();
  try {
    await (await fileFleetSecretStore(dir)).put("fleet-robo-refresh", "plain-refresh-token");
    const store = await fleetSecretStore(dir);
    storage.sealed = 0;

    expect(await store.get("fleet-robo-refresh")).toBe("plain-refresh-token");
    expect(await onDisk(dir, "fleet-robo-refresh")).toEqual(sealedAs("plain-refresh-token"));
    expect(await NodeFSP.readdir(NodePath.join(dir, "fleet-robo"))).toEqual(["fleet-robo-refresh"]);
    expect(await store.get("fleet-robo-refresh")).toBe("plain-refresh-token");
    expect(storage.sealed).toBe(1);
  } finally {
    await NodeFSP.rm(dir, { recursive: true, force: true });
  }
});
