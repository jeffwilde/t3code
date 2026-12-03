import { compareSemverVersions } from "./semver.ts";

/** How a running RoboCode client treats a newer build. */
export type ClientUpdateBehavior = "automatic" | "delayed" | "manual";

export const CLIENT_UPDATE_BEHAVIORS = ["automatic", "delayed", "manual"] as const;

export function isClientUpdateBehavior(value: unknown): value is ClientUpdateBehavior {
  return value === "automatic" || value === "delayed" || value === "manual";
}

/**
 * What an announced client build says about session servers it must not replace.
 * Absent on a normal release. Present only when that build would break a server
 * the upgrade leaves running.
 */
export interface ClientReleaseBackend {
  readonly minServerVersion?: string;
  readonly brokenServerVersions?: readonly string[];
  readonly orchestrationProtocol?: number;
}

/** A session server the client can see. `replacedWithApp` is the app's own local server. */
export interface RunningBackend {
  readonly serverVersion: string;
  readonly orchestrationProtocol: number | null;
  readonly replacedWithApp: boolean;
}

export type ClientUpgradeDecision =
  | { readonly action: "upgrade" }
  | { readonly action: "notify"; readonly reason: "active" | "delayed" | "manual" }
  | {
      readonly action: "hold";
      readonly reason: "backend";
      readonly serverVersion: string;
    };

function sameVersion(left: string, right: string): boolean {
  const a = left.trim();
  const b = right.trim();
  if (a === b) return true;
  return compareSemverVersions(a, b) === 0;
}

export function clientReleaseBackendDeclared(
  constraint: ClientReleaseBackend | null,
): constraint is ClientReleaseBackend {
  if (constraint === null) return false;
  return (
    constraint.minServerVersion !== undefined ||
    (constraint.brokenServerVersions?.length ?? 0) > 0 ||
    constraint.orchestrationProtocol !== undefined
  );
}

/** Reads `backend` from an update announcement. An empty object declares nothing. */
export function readClientReleaseBackend(raw: unknown): ClientReleaseBackend | null {
  if (typeof raw !== "object" || raw === null || !("backend" in raw)) return null;
  const backend = (raw as { readonly backend: unknown }).backend;
  if (typeof backend !== "object" || backend === null) return null;
  const record = backend as {
    readonly minServerVersion?: unknown;
    readonly brokenServerVersions?: unknown;
    readonly orchestrationProtocol?: unknown;
  };
  const minServerVersion =
    typeof record.minServerVersion === "string" && record.minServerVersion.trim() !== ""
      ? record.minServerVersion.trim()
      : undefined;
  const brokenServerVersions = Array.isArray(record.brokenServerVersions)
    ? record.brokenServerVersions.filter(
        (version): version is string => typeof version === "string" && version.trim() !== "",
      )
    : undefined;
  const orchestrationProtocol =
    typeof record.orchestrationProtocol === "number" &&
    Number.isInteger(record.orchestrationProtocol)
      ? record.orchestrationProtocol
      : undefined;
  const constraint: ClientReleaseBackend = {
    ...(minServerVersion === undefined ? {} : { minServerVersion }),
    ...(brokenServerVersions === undefined || brokenServerVersions.length === 0
      ? {}
      : { brokenServerVersions }),
    ...(orchestrationProtocol === undefined ? {} : { orchestrationProtocol }),
  };
  return clientReleaseBackendDeclared(constraint) ? constraint : null;
}

function backendHold(server: RunningBackend, constraint: ClientReleaseBackend): boolean {
  const version = server.serverVersion.trim();
  if (version === "") return true;
  if (constraint.brokenServerVersions?.some((broken) => sameVersion(version, broken))) {
    return true;
  }
  if (
    constraint.minServerVersion !== undefined &&
    compareSemverVersions(version, constraint.minServerVersion) < 0
  ) {
    return true;
  }
  if (constraint.orchestrationProtocol !== undefined) {
    return server.orchestrationProtocol !== constraint.orchestrationProtocol;
  }
  return false;
}

/**
 * Automatic installs only while the window is idle. Delayed and manual wait for a click.
 * A declared backend constraint blocks the install, including a click, when a server
 * this upgrade does not replace would break.
 */
export function decideClientUpgrade(input: {
  readonly behavior: ClientUpdateBehavior;
  readonly userRequested: boolean;
  readonly window: "active" | "idle";
  /** Null until the app has reported the servers it can see. */
  readonly runningBackends: readonly RunningBackend[] | null;
  readonly constraint: ClientReleaseBackend | null;
}): ClientUpgradeDecision {
  const constraint = input.constraint;
  if (clientReleaseBackendDeclared(constraint)) {
    if (input.runningBackends === null) {
      return { action: "hold", reason: "backend", serverVersion: "unknown" };
    }
    const breaking = input.runningBackends.find(
      (server) => !server.replacedWithApp && backendHold(server, constraint),
    );
    if (breaking !== undefined) {
      return {
        action: "hold",
        reason: "backend",
        serverVersion: breaking.serverVersion.trim() || "unknown",
      };
    }
  }

  if (input.userRequested) return { action: "upgrade" };
  if (input.behavior === "manual") return { action: "notify", reason: "manual" };
  if (input.behavior === "delayed") return { action: "notify", reason: "delayed" };
  if (input.window === "active") return { action: "notify", reason: "active" };
  return { action: "upgrade" };
}
