// @effect-diagnostics nodeBuiltinImport:off globalDate:off globalTimers:off -- Fleet attach uses the local control socket and the owner token file.
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { resolveDesktopAppControlAddress } from "@t3tools/shared/desktopAppControl";
import {
  readFleetFeedTargets,
  resolveFleetTargets,
} from "@t3tools/shared/fleet/adapters/liveplane";
import { roboLiveplaneCapability } from "@t3tools/shared/fleet/adapters/robo/liveplane-capability";
import {
  fleetAttachUrl,
  fleetRequestSignal,
  pairingCodeFromAttach,
} from "@t3tools/shared/fleetAttach";
import {
  applyDiscoveredFleetTargetDocument,
  parseFleetTargets,
} from "@t3tools/shared/fleetTopology";

import { fleetLiveplaneRef, fleetRoboConfig } from "./fleetClientBootstrap.ts";
import type { FleetSecretStore } from "./fleetRoboSignIn.ts";
import { sendFleetPairRequest } from "./fleetPairingSubmit.ts";
import { currentFleetTargetDocument, rememberFleetTargetDocument } from "./fleetTargetDocument.ts";

const ACCESS_SECRET = "fleet-robo-access";

export { fleetAttachUrl, pairingCodeFromAttach };

/**
 * The fleet's members. A Liveplane directory is the source; the hosts loaded at startup (the
 * installation's pinned members, else the cached `fleet-targets.json`) are used only when the
 * feed cannot be read. A feed answer replaces them for the main process and the renderer.
 */
export async function discoverFleetTargets(input: {
  readonly accessToken: string;
  readonly fetchImpl?: typeof fetch;
}): Promise<ReturnType<typeof parseFleetTargets>> {
  const fetchImpl = input.fetchImpl ?? fetch;
  const ref = fleetLiveplaneRef();
  const robo = fleetRoboConfig();
  // The Liveplane takes its own capability, which Robo issues for the owner's access token.
  const bearer =
    ref === null || robo === null
      ? null
      : await roboLiveplaneCapability({
          issuer: robo.issuer,
          accessToken: input.accessToken,
          fetchImpl,
          nowUnixMs: Date.now(),
          signal: fleetRequestSignal(),
        });
  const resolved = await resolveFleetTargets({
    pinnedJson: currentFleetTargetDocument() ?? "[]",
    ref,
    bearer,
    nowUnixMs: Date.now(),
    readKey: (subscription) =>
      readFleetFeedTargets({ subscription, fetchImpl, signal: fleetRequestSignal() }),
  });
  if (resolved.source === "feed") {
    const document = JSON.stringify(resolved.targets ?? []);
    applyDiscoveredFleetTargetDocument(document);
    rememberFleetTargetDocument(document);
  }
  return resolved.targets;
}

async function mint(
  origin: string,
  accessToken: string,
  fetchImpl: typeof fetch,
): Promise<string | null> {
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
 * After Robo sign-in, discover the fleet's members and ask each one that is not saved yet for
 * a pairing code. A host that is already connected is left alone, so startup does not mint
 * unused codes.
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
  const fetchImpl = input.fetchImpl ?? fetch;
  const targets = await discoverFleetTargets({ accessToken, fetchImpl });
  if (targets === null || targets.length === 0) return;
  const address = resolveDesktopAppControlAddress({
    stateDir: input.stateDir,
    platform: input.platform,
    tempDir: NodeOS.tmpdir(),
    userId: input.userId,
    joinPath: NodePath.join,
  }).address;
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
    if (!pending) break;
    await new Promise((resolve) => setTimeout(resolve, 1_000));
  }
  // The renderer vouches the attached hosts to each other (FleetJoinCoordinator): it holds their
  // sessions and this device's owner key, and joins them at these targets' fleet origins as soon
  // as their sessions are live, again whenever the attached set changes.
}
