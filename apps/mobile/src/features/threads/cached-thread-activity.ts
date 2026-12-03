import type { EnvironmentConnectionPhase } from "@t3tools/client-runtime/connection";
import { msg } from "gt-react-native";

import { m, type MessageResolver } from "../../i18n/messages";

/** Detail statuses from the thread subscription. A cached snapshot is readable, not live. */
type ThreadDetailFreshness = "empty" | "cached" | "synchronizing" | "live" | "deleted";

export interface CachedThreadActivityInput {
  readonly connectionState: EnvironmentConnectionPhase;
  readonly detailStatus: ThreadDetailFreshness;
  readonly environmentLabel: string | null;
  readonly awaitingApproval: boolean;
  readonly activeWorkStartedAt: string | null;
  readonly runlessWorkActive: boolean;
  readonly interruptible: boolean;
  readonly runStatus: string | null;
  /**
   * Accepted so a retry error can stay on the connection record. It does not change the
   * primary label: a closed route says Reconnecting, not Retrying connection.
   */
  readonly connectionError?: string | null;
}

export interface PresentedCachedThreadActivity {
  readonly authoritative: boolean;
  readonly primaryLabel: string | null;
  /** Null while the snapshot cannot report current work. The stored run status stays as it was. */
  readonly activeWorkStartedAt: string | null;
  readonly runlessWorkActive: boolean;
  readonly interruptible: boolean;
  readonly runStatus: string | null;
}

/**
 * Authoritative progress requires a connected socket and a thread projection that has caught
 * up. Anything else keeps the transcript and leaves run status unchanged.
 */
export function presentCachedThreadActivity(
  input: CachedThreadActivityInput,
  resolve: MessageResolver = m,
): PresentedCachedThreadActivity {
  const authoritative = input.connectionState === "connected" && input.detailStatus === "live";
  const primaryLabel = authoritative ? null : connectionPrimaryLabel(input, resolve);
  if (authoritative) {
    return {
      authoritative,
      primaryLabel,
      activeWorkStartedAt: input.activeWorkStartedAt,
      runlessWorkActive: input.runlessWorkActive,
      interruptible: input.interruptible,
      runStatus: input.runStatus,
    };
  }
  return {
    authoritative,
    primaryLabel,
    activeWorkStartedAt: null,
    runlessWorkActive: false,
    interruptible: false,
    runStatus: input.runStatus,
  };
}

function connectionPrimaryLabel(
  input: CachedThreadActivityInput,
  resolve: MessageResolver,
): string | null {
  if (input.awaitingApproval) {
    return resolve(msg("Awaiting device approval"));
  }
  // The socket is up and the header already has a sync label until the projection is live.
  if (input.connectionState === "connected") return null;
  if (input.connectionState === "connecting" || input.connectionState === "reconnecting") {
    return resolve(msg({ context: "connection status" })`Reconnecting`);
  }
  const environmentLabel = input.environmentLabel ?? resolve(msg("Environment"));
  return resolve(msg`Disconnected from ${{ environmentLabel }}`);
}

/** Caption under a message that has not been echoed by the server yet. Null shows the timestamp. */
export function pendingMessageCaption(
  input: { readonly acknowledged: boolean; readonly deliverable: boolean },
  resolve: MessageResolver = m,
): string | null {
  if (input.acknowledged) return null;
  if (!input.deliverable) return resolve(msg("Waiting for connection"));
  return resolve(msg({ context: "message not yet sent" })`Pending`);
}
