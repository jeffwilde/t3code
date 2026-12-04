import { joinRetryDelayMs } from "@t3tools/client-runtime/fleet";
import type { EnvironmentId } from "@t3tools/contracts";
import {
  configureFleetAttachService,
  fleetReleaseGrantRun,
  fleetSignInGeneration,
  type FleetGrantBooks,
} from "@t3tools/shared/fleetAttach";
import {
  applyPinnedFleetTargetDocument,
  rememberDiscoveredFleetTargets,
} from "@t3tools/shared/fleetTopology";
import { useEffect } from "react";

import { environmentCatalog } from "../../connection/catalog";
import { appAtomRegistry } from "../../state/atom-registry";
import { environmentSessionIdNow } from "../../state/session";
import {
  environmentConnectedAtom,
  environmentConnectionPhaseNow,
  pairEnvironment,
  savedConnectionsByIdAtom,
} from "../../state/use-remote-environment-registry";
import {
  IDLE_FLEET_ATTACH,
  fleetAttachReport,
  publishFleetAttach,
  registerFleetAttachCancel,
  registerFleetAttachKick,
} from "./fleetAttachKick";
import { runFleetAttachPass, type FleetClientHosts } from "./fleetAttachPass";
import {
  attachedHostsToJoin,
  installPhoneOwnerApproval,
  joinPhoneAttachedHosts,
} from "./fleetClient";
import { installationFleetAdapters } from "./fleetBootstrap";
import { loadFleetPersistedGrants, saveFleetPersistedGrants } from "./fleetGrantLedger";
import { refreshRoboAccount, roboAccessToken } from "./roboAccount";

const PASS_INTERVAL_MS = 2_000;
const PASSES_PER_RUN = 60;

/** The saved hosts as they stand now, or null until the catalog has loaded. */
function clientHosts(): FleetClientHosts | null {
  const catalog = appAtomRegistry.get(environmentCatalog.catalogValueAtom);
  if (!catalog.isReady) return null;
  const saved = new Set<string>(catalog.entries.keys());
  const connected = new Set<string>();
  const phases = new Map<string, string>();
  for (const environmentId of saved) {
    const id = environmentId as EnvironmentId;
    if (appAtomRegistry.get(environmentConnectedAtom(id))) connected.add(environmentId);
    // No runtime yet means the supervisor has not reported. Hold the saved route.
    phases.set(environmentId, environmentConnectionPhaseNow(id) ?? "recovering");
  }
  const origins = new Map<string, string>();
  const labels = new Map<string, string>();
  for (const connection of Object.values(appAtomRegistry.get(savedConnectionsByIdAtom))) {
    if (connection.httpBaseUrl.length > 0) {
      origins.set(connection.environmentId, connection.httpBaseUrl);
    }
    labels.set(connection.environmentId, connection.environmentLabel);
  }
  return {
    saved,
    connected,
    origins,
    labels,
    phases,
    sessionSettled: (environmentId) =>
      (environmentSessionIdNow(environmentId as EnvironmentId) ?? "").length > 0,
  };
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Connects this client to every host of the installation's fleet. With an owner account, it reads
 * the hosts from the fleet directory and asks each reachable host that is not yet a live pair for
 * a pairing through the installation's pairing adapter. Renders nothing; the fleet settings show
 * each host's state. Without a bootstrap that names all three adapters it does nothing.
 */
export function FleetAttachCoordinator() {
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- runs the attach loop and holds the kick and cancel registrations while mounted
  useEffect(() => {
    const { robo, directory, attachService } = installationFleetAdapters();
    if (robo === null) return;
    // Fleet screens approve changes with this phone's keystore key from here on.
    installPhoneOwnerApproval();
    void refreshRoboAccount(robo);
    if (directory === null || attachService === null) return;
    configureFleetAttachService(attachService);
    applyPinnedFleetTargetDocument(directory.pinnedJson);

    let stopped = false;
    let run = 0;
    const books: { current: FleetGrantBooks } = {
      current: {
        active: new Map(),
        persisted: [],
        failedAtUnixMs: new Map(),
        failureSignInGeneration: new Map(),
      },
    };
    const loaded = loadFleetPersistedGrants().then((records) => {
      if (books.current.persisted.length === 0) {
        books.current = { ...books.current, persisted: [...records] };
      }
    });

    const start = () => {
      if (stopped) return;
      const current = ++run;
      const active = () => !stopped && current === run;
      const settling = new Set<string>();
      void (async () => {
        await loaded;
        for (let pass = 0; pass < PASSES_PER_RUN && active(); pass += 1) {
          const token = await roboAccessToken(robo);
          if (!active()) return;
          // No account is not a failed connection: sign-in starts a new run.
          if (token === null) {
            publishFleetAttach(IDLE_FLEET_ATTACH);
            return;
          }
          const hosts = clientHosts();
          if (hosts !== null) {
            try {
              const result = await runFleetAttachPass({
                directory,
                attachService,
                token,
                issuer: robo.issuer,
                hosts,
                settling,
                books,
                run: current,
                signInGeneration: fleetSignInGeneration(),
                fetchImpl: fetch,
                nowUnixMs: Date.now,
                pair: async (pairingUrl, environmentId) => {
                  if (!active()) return "cancelled";
                  const outcome = await pairEnvironment(pairingUrl, environmentId as EnvironmentId);
                  return outcome.ok;
                },
                onBooksChanged: (next) => void saveFleetPersistedGrants(next.persisted),
                onTargets: (targets, source) => {
                  if (source === "feed") rememberDiscoveredFleetTargets(targets);
                },
              });
              if (!active()) return;
              publishFleetAttach(result.report);
              if (result.done) {
                // Every host is connected with a session: vouch them to each other at their
                // fleet origins, so the hosts pin each other and connect over the same route. A
                // failed join is retried with backoff while this run stands.
                const joining = attachedHostsToJoin(result.report.hosts);
                for (let failures = 1; active(); failures += 1) {
                  if (await joinPhoneAttachedHosts(joining)) return;
                  await sleep(joinRetryDelayMs(failures));
                }
                return;
              }
            } catch {
              // The next pass retries; the directory or a host may answer then.
            }
          }
          await sleep(PASS_INTERVAL_MS);
        }
        if (active()) publishFleetAttach({ ...fleetAttachReport(), phase: "failed" });
      })();
    };
    const cancel = () => {
      const inFlight = run;
      run += 1;
      books.current = fleetReleaseGrantRun(books.current, inFlight);
      publishFleetAttach(IDLE_FLEET_ATTACH);
    };

    registerFleetAttachKick(start);
    registerFleetAttachCancel(cancel);
    start();
    return () => {
      stopped = true;
      books.current = fleetReleaseGrantRun(books.current, run);
      run += 1;
      registerFleetAttachKick(null);
      registerFleetAttachCancel(null);
    };
  }, []);
  return null;
}
