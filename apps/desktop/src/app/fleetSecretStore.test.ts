// @effect-diagnostics nodeBuiltinImport:off -- Exercises the token files on disk.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { expect, it, vi } from "vite-plus/test";

const storage = vi.hoisted(() => ({ available: true }));
vi.mock("electron", () => ({
  safeStorage: {
    isEncryptionAvailable: () => storage.available,
    encryptString: (value: string) => Buffer.from(`sealed:${value}`),
    decryptString: (value: Buffer) => {
      const text = value.toString("utf8");
      if (!text.startsWith("sealed:")) throw new Error("not sealed");
      return text.slice("sealed:".length);
    },
  },
}));

import { fileFleetSecretStore, fleetSecretStore } from "./fleetRoboSignIn.ts";

async function stateDir() {
  return NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "t3-fleet-secrets-"));
}
const onDisk = (dir: string, name: string) =>
  NodeFSP.readFile(NodePath.join(dir, "fleet-robo", name), "utf8");

it("seals Robo tokens, and seals a plain-text token an older build left on first read", async () => {
  storage.available = true;
  const dir = await stateDir();
  try {
    await (await fileFleetSecretStore(dir)).put("fleet-robo-refresh", "refresh-token-from-before");
    const store = await fleetSecretStore(dir);

    expect(await store.get("fleet-robo-refresh")).toBe("refresh-token-from-before");
    expect(await onDisk(dir, "fleet-robo-refresh")).toBe("sealed:refresh-token-from-before");
    await store.put("fleet-robo-access", "new-access-token");
    expect(await onDisk(dir, "fleet-robo-access")).toBe("sealed:new-access-token");
    expect(await store.get("fleet-robo-access")).toBe("new-access-token");

    await NodeFSP.writeFile(
      NodePath.join(dir, "fleet-robo", "fleet-robo-identity"),
      Buffer.from([0, 255, 7]),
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
    expect(await onDisk(dir, "fleet-robo-access")).toBe("token");
  } finally {
    await NodeFSP.rm(dir, { recursive: true, force: true });
  }
});
