import {
  attachMissingHostsViaService,
  probeAttachService,
  type AttachServiceConfig,
} from "@t3tools/shared/fleet/adapters/attach-service";
import { roboLiveplaneCapability } from "@t3tools/shared/fleet/adapters/robo/liveplane-capability";
import {
  readFleetFeedTargets,
  resolveFleetTargets,
} from "@t3tools/shared/fleet/adapters/liveplane";
import {
  divideFleetHosts,
  fleetApplyGrantOutcome,
  fleetClaimGrantAttempt,
  fleetHostLabel,
  fleetRecentPersistedIds,
  fleetRequestSignal,
  type FleetAttachTarget,
  type FleetGrantBooks,
  type FleetGrantOutcome,
} from "@t3tools/shared/fleetAttach";

import type { FleetAttachReport, FleetHostAttach, FleetHostAttachState } from "./fleetAttachKick";
import type { FleetDirectory } from "./fleetBootstrap";

/** What this client knows about its saved hosts at the start of a pass. */
export interface FleetClientHosts {
  readonly saved: ReadonlySet<string>;
  readonly connected: ReadonlySet<string>;
  readonly origins: ReadonlyMap<string, string>;
  readonly labels: ReadonlyMap<string, string>;
  /** The connection supervisor's phase for each saved host. */
  readonly phases: ReadonlyMap<string, string>;
  /** True once the host has answered with this client's session. */
  readonly sessionSettled: (environmentId: string) => boolean;
}

export interface FleetAttachPassInput {
  readonly directory: FleetDirectory;
  readonly attachService: AttachServiceConfig;
  /** The owner's access token: the attach service's credential, traded at Robo for the Liveplane's. */
  readonly token: string;
  /** The Robo issuer that trades the token for a Liveplane feed capability. */
  readonly issuer: string;
  readonly hosts: FleetClientHosts;
  /** Hosts paired during this run, waiting for their session. */
  readonly settling: Set<string>;
  /** The grant books; the pass replaces them as grants settle. */
  readonly books: { current: FleetGrantBooks };
  readonly run: number;
  readonly signInGeneration: number;
  readonly fetchImpl: typeof fetch;
  readonly nowUnixMs: () => number;
  /** Save the pairing. `cancelled` when the run was stopped before it could write. */
  readonly pair: (pairingUrl: string, environmentId: string) => Promise<boolean | "cancelled">;
  /** Called after a grant settled as paired or failed, to persist the books. */
  readonly onBooksChanged?: (books: FleetGrantBooks) => void;
  /** The directory's target list, for anything else that checks fleet membership. */
  readonly onTargets?: (
    targets: readonly FleetAttachTarget[] | null,
    source: "feed" | "pin",
  ) => void;
}

export interface FleetAttachPassResult {
  readonly report: FleetAttachReport;
  /** Every host in the directory is connected with a session. */
  readonly done: boolean;
}

function hostLabel(target: FleetAttachTarget, labels: ReadonlyMap<string, string>): string {
  return labels.get(target.environmentId) ?? fleetHostLabel(target.origin) ?? target.origin;
}

/**
 * One pass: read the hosts from the directory (the pin only when the directory cannot be read),
 * keep live pairs, and ask each reachable unpaired host's attach service for a pairing.
 */
export async function runFleetAttachPass(
  input: FleetAttachPassInput,
): Promise<FleetAttachPassResult> {
  const bearer =
    input.directory.ref === null
      ? null
      : await roboLiveplaneCapability({
          issuer: input.issuer,
          accessToken: input.token,
          fetchImpl: input.fetchImpl,
          nowUnixMs: input.nowUnixMs(),
          signal: fleetRequestSignal(),
        });
  const resolved = await resolveFleetTargets({
    pinnedJson: input.directory.pinnedJson,
    ref: input.directory.ref,
    bearer,
    nowUnixMs: input.nowUnixMs(),
    readKey: (subscription) =>
      readFleetFeedTargets({
        subscription,
        fetchImpl: input.fetchImpl,
        signal: fleetRequestSignal(),
      }),
  });
  input.onTargets?.(resolved.targets, resolved.source);
  const targets = resolved.targets ?? [];
  if (targets.length === 0) {
    return { report: { phase: "failed", source: resolved.source, hosts: [] }, done: false };
  }

  const { hosts } = input;
  const nowUnixMs = input.nowUnixMs();
  const books = input.books;
  const plan = await divideFleetHosts({
    targets,
    savedEnvironmentIds: hosts.saved,
    connectedEnvironmentIds: hosts.connected,
    savedOrigins: hosts.origins,
    settlingEnvironmentIds: input.settling,
    connectionPhases: hosts.phases,
    grantLedger: {
      activeAttemptIds: new Set(books.current.active.keys()),
      persistedEnvironmentIds: fleetRecentPersistedIds({
        records: books.current.persisted,
        nowUnixMs,
        approvedOrigins: new Map(targets.map((target) => [target.environmentId, target.origin])),
      }),
      failedAtUnixMs: books.current.failedAtUnixMs,
      failureSignInGeneration: books.current.failureSignInGeneration,
      nowUnixMs,
      signInGeneration: input.signInGeneration,
    },
    probe: (origin) => probeAttachService(origin, input.attachService, input.fetchImpl),
  });

  const outcomes = new Map<string, FleetGrantOutcome>();
  if (plan.attach.length > 0) {
    await attachMissingHostsViaService({
      config: input.attachService,
      accessToken: input.token,
      targets: plan.attach,
      savedEnvironmentIds: new Set<string>(),
      fetchImpl: input.fetchImpl,
      claim: (environmentId) => {
        const next = fleetClaimGrantAttempt({
          active: books.current.active,
          environmentId,
          run: input.run,
        });
        books.current = { ...books.current, active: next.active };
        return next.claimed;
      },
      settle: (environmentId, outcome) => {
        outcomes.set(environmentId, outcome);
        const origin =
          plan.attach.find((target) => target.environmentId === environmentId)?.origin ?? "";
        books.current = fleetApplyGrantOutcome({
          books: books.current,
          environmentId,
          run: input.run,
          outcome,
          origin,
          nowUnixMs: input.nowUnixMs(),
          signInGeneration: input.signInGeneration,
        });
        if (outcome !== "cancelled") input.onBooksChanged?.(books.current);
      },
      pair: async (pairingUrl, environmentId) => {
        const wrote = await input.pair(pairingUrl, environmentId);
        if (wrote === true) input.settling.add(environmentId);
        return wrote;
      },
    });
  }

  const keep = new Set(plan.keep);
  const live = (environmentId: string) =>
    hosts.connected.has(environmentId) && hosts.sessionSettled(environmentId);
  const stateOf = (environmentId: string): FleetHostAttachState => {
    if (live(environmentId)) return "connected";
    const outcome = outcomes.get(environmentId);
    if (outcome === "persisted") return "waiting";
    if (outcome === "failed") return "failed";
    if (outcome === "cancelled") return "attaching";
    if (keep.has(environmentId)) {
      if (books.current.active.has(environmentId)) return "attaching";
      return books.current.failedAtUnixMs.has(environmentId) ? "failed" : "waiting";
    }
    // Not kept and not attached: the probe found no attach service.
    return "offline";
  };
  const reportHosts: FleetHostAttach[] = targets.map((target) => ({
    environmentId: target.environmentId,
    origin: target.origin,
    label: hostLabel(target, hosts.labels),
    state: stateOf(target.environmentId),
  }));
  const done = reportHosts.every((host) => host.state === "connected");
  return {
    report: { phase: done ? "done" : "attaching", source: resolved.source, hosts: reportHosts },
    done,
  };
}
