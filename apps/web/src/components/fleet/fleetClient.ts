import type { FleetPlatformAdapter, FleetRpc } from "@t3tools/client-runtime/fleet";
import {
  FleetError,
  type DesktopBridge,
  type EnvironmentId,
  type FleetOperationRequest,
  type FleetRepairPrepareResult,
  type OwnerProof,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import { createContext, use } from "react";

import { isWebUrl } from "../../browser/webUrl";

/** What the fleet views need from the app: the hosts' fleet RPCs, the platform, the owner's approval. */
export interface FleetClient {
  readonly rpc: FleetRpc;
  readonly platform: FleetPlatformAdapter;
  /** Web only: claims a tab during the click, because the page opens after the host answers. */
  readonly reserveTab?: () => void;
  /**
   * The owner's approval of exactly this request for these hosts (absent: every member). Approving
   * a change a host waits on passes that operation's id, which the approval must carry.
   */
  readonly approve: (
    request: FleetOperationRequest,
    hosts: ReadonlyArray<EnvironmentId> | undefined,
    operationId?: string,
    via?: EnvironmentId,
  ) => Effect.Effect<OwnerProof, FleetError>;
  /** Starts a prepared repair as a thread in the app; without it nothing offers a fix. */
  readonly launchRepair?: (prepared: FleetRepairPrepareResult) => Effect.Effect<void, FleetError>;
}

export const FleetClientContext = createContext<FleetClient | null>(null);

export function useFleetClient(): FleetClient | null {
  return use(FleetClientContext);
}

export function makeWebFleetPlatform(target: Pick<Window, "open"> = window) {
  let reserved: Window | null = null;
  const platform: FleetPlatformAdapter = {
    openUrl: (url) =>
      Effect.sync(() => {
        if (!isWebUrl(url)) return;
        const tab = reserved;
        reserved = null;
        if (tab !== null && !tab.closed) tab.location.href = url;
        else target.open(url, "_blank", "noopener,noreferrer");
      }),
    CodeEntry: null,
  };
  const reserveTab = () => {
    if (reserved !== null && !reserved.closed) return;
    reserved = target.open("", "_blank");
    if (reserved !== null) reserved.opener = null;
  };
  return { platform, reserveTab };
}

const isLoopbackRedirect = (url: string) => {
  try {
    const redirect = new URL(new URL(url).searchParams.get("redirect_uri") ?? "");
    return (
      redirect.protocol === "http:" &&
      (redirect.hostname === "localhost" || redirect.hostname === "127.0.0.1")
    );
  } catch {
    return false;
  }
};

/**
 * The system browser, and the desktop's loopback listener for pages that redirect to this
 * machine. One capture per page: the listener opens the page itself, so it never opens twice.
 */
export function makeDesktopFleetPlatform(
  bridge: Pick<DesktopBridge, "openExternal" | "receiveProviderAuthCallback">,
): FleetPlatformAdapter {
  // Kept until `captureLoopback` takes the result: the page may finish before it is asked for.
  const captures = new Map<string, Promise<string>>();
  const capture = (url: string) => {
    const running = captures.get(url);
    if (running !== undefined) return running;
    const started = bridge.receiveProviderAuthCallback(url);
    captures.set(url, started);
    void started.catch(() => captures.delete(url));
    return started;
  };
  return {
    openUrl: (url) =>
      Effect.promise(async () => {
        if (!isWebUrl(url)) return;
        if (isLoopbackRedirect(url)) {
          void capture(url).catch(() => undefined);
          return;
        }
        await bridge.openExternal(url).catch(() => false);
      }),
    captureLoopback: (url) =>
      Effect.tryPromise({
        try: () => capture(url).finally(() => captures.delete(url)),
        catch: () =>
          new FleetError({
            reason: "failed",
            detail: "The sign-in did not come back to this app. Try again.",
          }),
      }),
    CodeEntry: null,
  };
}
