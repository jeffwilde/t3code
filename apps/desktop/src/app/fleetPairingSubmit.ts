// @effect-diagnostics nodeBuiltinImport:off -- The control socket is a local Unix socket.
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodeNet from "node:net";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { resolveDesktopAppControlAddress } from "@t3tools/shared/desktopAppControl";

interface FleetPairing {
  readonly environmentId: string;
  readonly origin: string;
  readonly pairingCode: string;
}

function parsePairings(raw: string): readonly FleetPairing[] | null {
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!Array.isArray(value) || value.length > 32) return null;
  const pairings: FleetPairing[] = [];
  for (const item of value) {
    if (!item || typeof item !== "object" || Array.isArray(item)) return null;
    const record = item as Record<string, unknown>;
    if (
      Object.keys(record).length !== 3 ||
      typeof record.environmentId !== "string" ||
      typeof record.origin !== "string" ||
      typeof record.pairingCode !== "string" ||
      record.pairingCode.length < 8 ||
      record.pairingCode.length > 512 ||
      /\s/.test(record.pairingCode)
    ) {
      return null;
    }
    pairings.push({
      environmentId: record.environmentId,
      origin: record.origin,
      pairingCode: record.pairingCode,
    });
  }
  return pairings;
}

export function sendFleetPairRequest(
  address: string,
  pairing: {
    readonly environmentId: string;
    readonly origin: string;
    readonly pairingCode?: string;
  },
): Promise<"paired" | "saved" | "absent" | "retry" | "reject"> {
  const requestId = NodeCrypto.randomBytes(8).toString("hex");
  const request = {
    version: 1,
    requestId,
    type: "fleet-pair",
    environmentId: pairing.environmentId,
    origin: pairing.origin,
    ...(pairing.pairingCode === undefined ? {} : { pairingCode: pairing.pairingCode }),
  };
  return new Promise((resolve) => {
    const socket = NodeNet.createConnection(address);
    let data = "";
    const finish = (result: "paired" | "saved" | "absent" | "retry" | "reject") => {
      socket.destroy();
      resolve(result);
    };
    socket.setTimeout(8_000);
    socket.on("timeout", () => finish("retry"));
    socket.on("error", () => finish("retry"));
    socket.on("connect", () => socket.write(`${JSON.stringify(request)}\n`));
    socket.on("data", (chunk) => {
      data += chunk.toString("utf8");
      const newline = data.indexOf("\n");
      if (newline === -1) return;
      let parsed: unknown;
      try {
        parsed = JSON.parse(data.slice(0, newline));
      } catch {
        finish("reject");
        return;
      }
      if (!parsed || typeof parsed !== "object") {
        finish("reject");
        return;
      }
      const record = parsed as Record<string, unknown>;
      if (
        record.ok === true &&
        (record.result === "paired" || record.result === "saved" || record.result === "absent")
      ) {
        finish(record.result);
        return;
      }
      if (record.code === "renderer-unavailable" || record.code === "request-timeout") {
        finish("retry");
        return;
      }
      finish("reject");
    });
  });
}

/** Submit owner-only pairing records once Robo identity exists. Codes are removed after success. */
export async function submitFleetPairings(input: {
  readonly stateDir: string;
  readonly platform: NodeJS.Platform;
  readonly userId: number | undefined;
  readonly pairingsPath: string;
  readonly identityReady: () => boolean;
}): Promise<void> {
  const address = resolveDesktopAppControlAddress({
    stateDir: input.stateDir,
    platform: input.platform,
    tempDir: NodeOS.tmpdir(),
    userId: input.userId,
    joinPath: NodePath.join,
  }).address;
  for (let attempt = 0; attempt < 1800; attempt += 1) {
    if (!input.identityReady()) {
      await new Promise((resolve) => setTimeout(resolve, 1_000));
      continue;
    }
    let raw: string;
    try {
      raw = await NodeFSP.readFile(input.pairingsPath, "utf8");
    } catch {
      return;
    }
    const pairings = parsePairings(raw);
    if (pairings === null || pairings.length === 0) return;
    const remaining: FleetPairing[] = [];
    let rejected = false;
    for (const pairing of pairings) {
      const result = await sendFleetPairRequest(address, pairing);
      if (result === "paired" || result === "saved") continue;
      remaining.push(pairing);
      if (result === "reject" || result === "absent") rejected = true;
    }
    await NodeFSP.writeFile(
      input.pairingsPath,
      `${JSON.stringify(remaining.map(({ environmentId, origin, pairingCode }) => ({ environmentId, origin, pairingCode })))}\n`,
      { mode: 0o600 },
    );
    if (remaining.length === 0 || rejected) return;
    await new Promise((resolve) => setTimeout(resolve, 1_000));
  }
}
