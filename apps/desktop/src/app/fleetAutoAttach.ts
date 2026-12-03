// @effect-diagnostics nodeBuiltinImport:off -- Fleet attach uses the local control socket and the owner token file.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { resolveDesktopAppControlAddress } from "@t3tools/shared/desktopAppControl";
import { fleetAttachUrl, pairingCodeFromAttach } from "@t3tools/shared/fleetAttach";
import { parseFleetTargets } from "@t3tools/shared/fleetTopology";

import type { FleetSecretStore } from "./fleetRoboSignIn.ts";
import { sendFleetPairRequest } from "./fleetPairingSubmit.ts";

const ACCESS_SECRET = "fleet-robo-access";

export { fleetAttachUrl, pairingCodeFromAttach };

async function readTargets(stateDir: string, homeDirectory: string): Promise<ReturnType<typeof parseFleetTargets>> {
  for (const candidate of [
    NodePath.join(stateDir, "fleet-targets.json"),
    NodePath.join(homeDirectory, ".local", "share", "t3code-fleet", "fleet-targets.json"),
  ]) {
    try {
      const parsed = parseFleetTargets(await NodeFSP.readFile(candidate, "utf8"));
      if (parsed !== null && parsed.length > 0) return parsed;
    } catch {
      continue;
    }
  }
  return null;
}

async function mint(origin: string, accessToken: string, fetchImpl: typeof fetch): Promise<string | null> {
  const attach = fleetAttachUrl(origin);
  if (attach === null) return null;
  let response: Response;
  try {
    response = await fetchImpl(attach, {
      method: "POST",
      redirect: "error",
      headers: { authorization: `Bearer ${accessToken}` },
    });
  } catch {
    return null;
  }
  if (!response.ok) return null;
  try {
    return pairingCodeFromAttach(origin, await response.json());
  } catch {
    return null;
  }
}

/**
 * Ask each saved fleet host for a pairing code after Robo sign-in.
 * A host that is already connected is left alone, so startup does not mint unused codes.
 */
export async function attachMissingFleetHosts(input: {
  readonly store: FleetSecretStore;
  readonly stateDir: string;
  readonly homeDirectory: string;
  readonly platform: NodeJS.Platform;
  readonly userId: number | undefined;
  readonly fetchImpl?: typeof fetch;
}): Promise<void> {
  const accessToken = await input.store.get(ACCESS_SECRET);
  if (accessToken === null || accessToken.length < 20 || /\s/.test(accessToken)) return;
  const targets = await readTargets(input.stateDir, input.homeDirectory);
  if (targets === null) return;
  const address = resolveDesktopAppControlAddress({
    stateDir: input.stateDir,
    platform: input.platform,
    tempDir: NodeOS.tmpdir(),
    userId: input.userId,
    joinPath: NodePath.join,
  }).address;
  const fetchImpl = input.fetchImpl ?? fetch;
  for (let attempt = 0; attempt < 60; attempt += 1) {
    let pending = false;
    for (const target of targets) {
      const probe = await sendFleetPairRequest(address, {
        environmentId: target.environmentId,
        origin: target.origin,
      });
      if (probe === "saved") continue;
      if (probe === "retry") {
        pending = true;
        continue;
      }
      if (probe !== "absent") continue;
      const pairingCode = await mint(target.origin, accessToken, fetchImpl);
      if (pairingCode === null) {
        pending = true;
        continue;
      }
      const paired = await sendFleetPairRequest(address, {
        environmentId: target.environmentId,
        origin: target.origin,
        pairingCode,
      });
      if (paired === "retry") pending = true;
    }
    if (!pending) return;
    await new Promise((resolve) => setTimeout(resolve, 1_000));
  }
}
