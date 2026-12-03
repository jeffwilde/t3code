import {
  makeFleetApprover,
  makeOwnerApprove,
  makeRuntimeFleetRpc,
  type FleetApprover,
} from "@t3tools/client-runtime/fleet";
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import { FleetError, type FleetRepairPrepareResult } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import { useState } from "react";

import { connectionAtomRuntime } from "../../connection/runtime";
import { loadOrCreateDeviceApprovalKey } from "../../fleet/deviceApprovalKey";
import { isGuestPage } from "../../guestPage";
import { useNewThreadHandler } from "../../hooks/useHandleNewThread";
import { useScratchProject } from "../../hooks/useScratchProject";
import { useStableCallback } from "../../hooks/useStableCallback";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { primaryEnvironmentIdAtom } from "../../state/primaryEnvironment";
import { serverEnvironment } from "../../state/server";
import { makeDesktopFleetPlatform, makeWebFleetPlatform, type FleetClient } from "./fleetClient";

let approverPromise: Promise<FleetApprover> | null = null;

/** This device's approver; the key is made on first use and kept in the browser's key store. */
export const deviceApprover: Effect.Effect<FleetApprover, FleetError> = Effect.tryPromise({
  try: () => {
    approverPromise ??= loadOrCreateDeviceApprovalKey().then(makeFleetApprover);
    // A failed attempt (storage blocked, say) is tried again next time.
    void approverPromise.catch(() => {
      approverPromise = null;
    });
    return approverPromise;
  },
  catch: () =>
    new FleetError({ reason: "failed", detail: "This device cannot keep an approval key." }),
});

let client: FleetClient | null | undefined;

function makeAppFleetClient(): FleetClient | null {
  // No session on a guest page, and no WebCrypto outside a secure context: no fleet-wide actions.
  if (typeof window === "undefined" || isGuestPage() || globalThis.crypto?.subtle === undefined) {
    return null;
  }
  const rpc = makeRuntimeFleetRpc({
    registry: appAtomRegistry,
    runtime: connectionAtomRuntime,
    providers: serverEnvironment.providersValueAtom,
  });
  const bridge = window.desktopBridge;
  const web = bridge === undefined ? makeWebFleetPlatform() : null;
  return {
    rpc,
    platform: bridge === undefined ? web!.platform : makeDesktopFleetPlatform(bridge),
    ...(web === null ? {} : { reserveTab: web.reserveTab }),
    approve: makeOwnerApprove({
      rpc,
      approver: deviceApprover,
      coordinator: () => appAtomRegistry.get(primaryEnvironmentIdAtom),
    }),
  };
}

/**
 * The app's fleet client: the hosts' fleet RPCs over the app's own environment connections, and
 * this device's approval key. One per page, so every view shares its models.
 */
export function appFleetClient(): FleetClient | null {
  if (client === undefined) client = makeAppFleetClient();
  return client;
}

/** The app's fleet client, with "Fix" opening the host's repair prompt as a new thread. */
export function useAppFleetClient(): FleetClient | null {
  const handleNewThread = useNewThreadHandler();
  const { openScratchProject } = useScratchProject();
  const launch = useStableCallback(async (prepared: FleetRepairPrepareResult) => {
    const ref = prepared.projectRef;
    const project =
      ref.kind === "config-repository"
        ? { environmentId: ref.environmentId, id: ref.projectId }
        : await openScratchProject(ref.environmentId);
    if (project === null) throw new Error("No project for the fix.");
    const opened = await handleNewThread(scopeProjectRef(project.environmentId, project.id), {
      prompt: prepared.prompt,
    });
    if (opened === null) throw new Error("No thread for the fix.");
  });
  const [withRepair] = useState(() => {
    const base = appFleetClient();
    if (base === null) return null;
    return {
      ...base,
      launchRepair: (prepared: FleetRepairPrepareResult) =>
        Effect.tryPromise({
          try: () => launch(prepared),
          catch: () =>
            new FleetError({ reason: "failed", detail: "The fix could not open a thread." }),
        }),
    } satisfies FleetClient;
  });
  return withRepair;
}
