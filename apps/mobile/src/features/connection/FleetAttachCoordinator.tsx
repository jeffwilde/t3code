import { requireNativeModule } from "expo";
import Constants from "expo-constants";
import { useEffect } from "react";
import { Platform } from "react-native";
import type { EnvironmentId } from "@t3tools/contracts";
import {
  attachMissingFleetHostsViaGrant,
  divideFleetHosts,
  fleetApplyGrantOutcome,
  fleetAttachPassComplete,
  fleetClaimGrantAttempt,
  fleetHostSessionSettled,
  fleetPersistPairing,
  fleetRecentPersistedIds,
  fleetReleaseGrantRun,
  fleetRequestSignal,
  fleetSignInGeneration,
  fleetTargetDocumentFromText,
  probeFleetGrant,
  type FleetGrantBooks,
  type FleetPersistedGrant,
} from "@t3tools/shared/fleetAttach";
import {
  parseFleetLiveplaneRef,
  resolveFleetTargets,
  type FleetFeedSubscription,
} from "@t3tools/shared/fleetLiveplaneFeed";
import { rememberDiscoveredFleetTargets } from "@t3tools/shared/fleetTopology";

import { environmentCatalog } from "../../connection/catalog";
import { appAtomRegistry } from "../../state/atom-registry";
import {
  environmentConnectedAtom,
  environmentConnectionPhaseNow,
  pairEnvironment,
  savedConnectionsByIdAtom,
} from "../../state/use-remote-environment-registry";
import {
  publishFleetAttach,
  registerFleetAttachCancel,
  registerFleetAttachKick,
} from "./fleetAttachKick";
import { loadFleetPersistedGrants, saveFleetPersistedGrants } from "./fleetGrantLedger";
import { environmentSessionIdNow } from "../../state/session";

const AUDIENCE = "https://t3.robo.ai";

interface FleetExtra {
  readonly fleetPrivate?: boolean;
  readonly fleetLiveplane?: string;
  readonly fleetTargets?: string;
}

function fleetExtra(): FleetExtra | null {
  const extra = Constants.expoConfig?.extra;
  if (extra === null || extra === undefined || typeof extra !== "object") return null;
  return extra as FleetExtra;
}

function savedEnvironmentIds(): ReadonlySet<string> | null {
  const catalog = appAtomRegistry.get(environmentCatalog.catalogValueAtom);
  if (!catalog.isReady) return null;
  return new Set(catalog.entries.keys());
}

function connectionPhases(saved: ReadonlySet<string>): ReadonlyMap<string, string> {
  const phases = new Map<string, string>();
  for (const environmentId of saved) {
    // No runtime yet means the supervisor has not reported. Hold the saved route.
    phases.set(
      environmentId,
      environmentConnectionPhaseNow(environmentId as EnvironmentId) ?? "recovering",
    );
  }
  return phases;
}

function connectedEnvironmentIds(saved: ReadonlySet<string>): ReadonlySet<string> {
  const connected = new Set<string>();
  for (const environmentId of saved) {
    if (appAtomRegistry.get(environmentConnectedAtom(environmentId as EnvironmentId))) {
      connected.add(environmentId);
    }
  }
  return connected;
}

async function readFeedValue(subscription: FleetFeedSubscription): Promise<string | null> {
  const endpoint = subscription.accessRequest.audience.replace(/\/$/, "");
  const response = await fetch(`${endpoint}/liveplane.feed.v1.FeedService/Subscribe`, {
    method: "POST",
    redirect: "error",
    signal: fleetRequestSignal(),
    headers: {
      authorization: subscription.authorization,
      "content-type": "application/connect+json",
      "connect-protocol-version": "1",
    },
    body: JSON.stringify({
      stateSet: subscription.body.stateSet,
      selector: { exactKeys: subscription.body.selector.exactKeys, keyPrefixes: [] },
    }),
  });
  if (!response.ok) return null;
  return fleetTargetDocumentFromText(await response.text());
}

interface AttachPass {
  readonly done: boolean;
  readonly paired: number;
  readonly pending: number;
  readonly saved: number;
  readonly offline: readonly string[];
}

function savedOrigins(): ReadonlyMap<string, string> {
  const connections = appAtomRegistry.get(savedConnectionsByIdAtom);
  const origins = new Map<string, string>();
  for (const [environmentId, connection] of Object.entries(connections)) {
    if (connection.httpBaseUrl.length > 0) origins.set(environmentId, connection.httpBaseUrl);
  }
  return origins;
}

async function readSignedIn(): Promise<boolean> {
  try {
    return await requireNativeModule<{ roboSignedIn(): Promise<boolean> }>(
      "T3NativeControls",
    ).roboSignedIn();
  } catch {
    return false;
  }
}

interface GrantMemory {
  active: Map<string, number>;
  persisted: FleetPersistedGrant[];
  failedAtUnixMs: Map<string, number>;
  failureSignInGeneration: Map<string, number>;
}

function asBooks(memory: GrantMemory): FleetGrantBooks {
  return {
    active: memory.active,
    persisted: memory.persisted,
    failedAtUnixMs: memory.failedAtUnixMs,
    failureSignInGeneration: memory.failureSignInGeneration,
  };
}

function adopt(memory: GrantMemory, books: FleetGrantBooks): void {
  memory.active = new Map(books.active);
  memory.persisted = [...books.persisted];
  memory.failedAtUnixMs = new Map(books.failedAtUnixMs);
  memory.failureSignInGeneration = new Map(books.failureSignInGeneration);
}

async function attachOnce(
  extra: FleetExtra,
  token: string,
  settling: Set<string>,
  memory: GrantMemory,
  runId: number,
  allowWrite: () => boolean,
  ensureLoaded: () => Promise<void>,
  markPersisted: () => void,
): Promise<AttachPass> {
  await ensureLoaded();
  if (!allowWrite()) return { done: false, paired: 0, pending: 0, saved: 0, offline: [] };
  const saved = savedEnvironmentIds();
  if (saved === null) return { done: false, paired: 0, pending: 0, saved: 0, offline: [] };
  const connected = connectedEnvironmentIds(saved);
  const ref = parseFleetLiveplaneRef(extra.fleetLiveplane ?? "");
  const bearer = ref === null ? null : token;
  const resolved = await resolveFleetTargets({
    pinnedJson: extra.fleetTargets ?? "[]",
    ref,
    bearer,
    nowUnixMs: Date.now(),
    readKey: (subscription) => readFeedValue(subscription),
  });
  rememberDiscoveredFleetTargets(resolved.targets);
  const targets = resolved.targets;
  if (targets === null || targets.length === 0) {
    return { done: false, paired: 0, pending: 0, saved: saved.size, offline: [] };
  }
  const nowUnixMs = Date.now();
  const plan = await divideFleetHosts({
    targets,
    savedEnvironmentIds: saved,
    connectedEnvironmentIds: connected,
    savedOrigins: savedOrigins(),
    settlingEnvironmentIds: settling,
    connectionPhases: connectionPhases(saved),
    grantLedger: {
      activeAttemptIds: new Set(memory.active.keys()),
      persistedEnvironmentIds: fleetRecentPersistedIds({
        records: memory.persisted,
        nowUnixMs,
        approvedOrigins: new Map(targets.map((target) => [target.environmentId, target.origin])),
      }),
      failedAtUnixMs: memory.failedAtUnixMs,
      failureSignInGeneration: memory.failureSignInGeneration,
      nowUnixMs,
      signInGeneration: fleetSignInGeneration(),
    },
    probe: (origin) => probeFleetGrant(origin, fetch),
  });
  const offline = plan.offline.map((host) => host.label);
  const awaitingSession = plan.keep.filter(
    (environmentId) =>
      !fleetHostSessionSettled({
        connected: connected.has(environmentId),
        sessionId: environmentSessionIdNow(environmentId as EnvironmentId),
      }),
  ).length;
  if (plan.attach.length === 0) {
    return {
      done: fleetAttachPassComplete({
        attachRemaining: 0,
        offline: offline.length,
        awaitingSession,
      }),
      paired: 0,
      pending: offline.length + awaitingSession,
      saved: saved.size,
      offline,
    };
  }
  const result = await attachMissingFleetHostsViaGrant({
    accessToken: token,
    targets: plan.attach,
    savedEnvironmentIds: new Set<string>(),
    fetchImpl: fetch,
    claim: (environmentId) => {
      const next = fleetClaimGrantAttempt({
        active: memory.active,
        environmentId,
        run: runId,
      });
      memory.active = new Map(next.active);
      return next.claimed;
    },
    settle: (environmentId, outcome) => {
      const origin =
        plan.attach.find((target) => target.environmentId === environmentId)?.origin ?? "";
      adopt(
        memory,
        fleetApplyGrantOutcome({
          books: asBooks(memory),
          environmentId,
          run: runId,
          outcome,
          origin,
          nowUnixMs: Date.now(),
          signInGeneration: fleetSignInGeneration(),
        }),
      );
      if (outcome !== "cancelled") {
        markPersisted();
        void saveFleetPersistedGrants(memory.persisted);
      }
    },
    pair: async (pairingUrl, environmentId) => {
      const signedIn = await readSignedIn();
      const outcome = await fleetPersistPairing({
        allowWrite,
        signedIn,
        write: async () => {
          const result = await pairEnvironment(pairingUrl, environmentId as EnvironmentId);
          if (result.ok) settling.add(environmentId);
          return result.ok;
        },
      });
      if (outcome === "cancelled") return "cancelled";
      return outcome === "persisted";
    },
  });
  const pending = result.pending + offline.length + result.paired;
  return {
    done: false,
    paired: result.paired,
    pending,
    saved: saved.size,
    offline,
  };
}

/**
 * After Robo Auth has an account, attach each approved host that is reachable
 * and not already a fresh live pair. An offline host is named and left alone.
 * The host list comes from Liveplane, with the build pin only when that read
 * fails. Existing session databases stay on the hosts.
 */
export function FleetAttachCoordinator() {
  useEffect(() => {
    if (Platform.OS !== "android") return;
    const extra = fleetExtra();
    if (extra?.fleetPrivate !== true) return;
    let stopped = false;
    let run = 0;
    let diskApplied = false;
    let loadPromise: Promise<void> | null = null;
    const memory: GrantMemory = {
      active: new Map(),
      persisted: [],
      failedAtUnixMs: new Map(),
      failureSignInGeneration: new Map(),
    };
    const ensureLoaded = (): Promise<void> => {
      loadPromise ??= loadFleetPersistedGrants()
        .then((records) => {
          if (stopped || diskApplied) return;
          diskApplied = true;
          if (memory.persisted.length === 0) memory.persisted = [...records];
        })
        .catch(() => {
          diskApplied = true;
        });
      return loadPromise;
    };
    const releaseRun = (runId: number) => {
      adopt(memory, fleetReleaseGrantRun(asBooks(memory), runId));
    };
    const start = () => {
      if (stopped) return;
      const current = ++run;
      const settling = new Set<string>();
      const allowWrite = () => !stopped && current === run;
      void (async () => {
        let last: AttachPass = { done: false, paired: 0, pending: 0, saved: 0, offline: [] };
        let sawToken = false;
        for (let attempt = 0; attempt < 60 && !stopped && current === run; attempt += 1) {
          let token = "";
          try {
            token = await requireNativeModule<{ roboAccessToken(): Promise<string> }>(
              "T3NativeControls",
            ).roboAccessToken();
          } catch {
            token = "";
          }
          if (current !== run) return;
          if (token.length >= 20 && !/\s/.test(token)) {
            if (!sawToken) {
              sawToken = true;
              publishFleetAttach({
                phase: "attaching",
                paired: 0,
                pending: 0,
                saved: 0,
                offline: [],
              });
            }
            try {
              last = await attachOnce(
                extra,
                token,
                settling,
                memory,
                current,
                allowWrite,
                ensureLoaded,
                () => {
                  diskApplied = true;
                },
              );
              if (current !== run) return;
              if (last.done) {
                publishFleetAttach({
                  phase: "saved",
                  paired: last.paired,
                  pending: 0,
                  saved: last.saved,
                  offline: last.offline,
                });
                return;
              }
              publishFleetAttach({
                phase: "attaching",
                paired: last.paired,
                pending: last.pending,
                saved: last.saved,
                offline: last.offline,
              });
            } catch {
              // The next attempt waits for the catalog or the grant.
            }
          }
          await new Promise((resolve) => setTimeout(resolve, 1_000));
        }
        if (!stopped && current === run) {
          // No Robo account yet is not a failed connection.
          publishFleetAttach(
            sawToken
              ? {
                  phase: "failed",
                  paired: last.paired,
                  pending: last.pending,
                  saved: last.saved,
                  offline: last.offline,
                }
              : { phase: "idle", paired: 0, pending: 0, saved: last.saved, offline: [] },
          );
        }
      })();
    };
    const cancel = () => {
      const inFlight = run;
      run += 1;
      releaseRun(inFlight);
      publishFleetAttach({ phase: "idle", paired: 0, pending: 0, saved: 0, offline: [] });
    };
    registerFleetAttachKick(start);
    registerFleetAttachCancel(cancel);
    start();
    return () => {
      stopped = true;
      const inFlight = run;
      run += 1;
      releaseRun(inFlight);
      registerFleetAttachKick(null);
      registerFleetAttachCancel(null);
    };
  }, []);
  return null;
}
