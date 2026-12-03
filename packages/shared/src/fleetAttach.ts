/**
 * Plan which fleet hosts a client still needs a pairing for, and keep one pairing per host in
 * flight. Talking to a pairing route belongs to the installation's pairing adapter.
 */
import {
  attachMissingHostsViaService,
  attachServiceUrl,
  pairingCodeFromAttach,
  probeAttachService,
  type AttachServiceConfig,
} from "./fleet/adapters/attach-service/attachService.ts";
import { parseFleetTargets } from "./fleetTopology.ts";

export interface FleetAttachTarget {
  readonly environmentId: string;
  readonly origin: string;
}

/** Bound a fleet request so a quiet host cannot leave the account page on "Connecting". */
export function fleetRequestSignal(timeoutMs = 8_000): AbortSignal {
  if (typeof AbortSignal.timeout === "function") return AbortSignal.timeout(timeoutMs);
  const controller = new AbortController();
  // @effect-diagnostics-next-line globalTimers:off -- React Native has no AbortSignal.timeout.
  setTimeout(() => controller.abort(), timeoutMs);
  return controller.signal;
}

/** Hosts whose environment is not already saved. The saved set is not copied. */
export function selectMissingFleetHosts(
  targets: readonly FleetAttachTarget[],
  savedEnvironmentIds: ReadonlySet<string>,
): readonly FleetAttachTarget[] {
  return targets.filter((target) => !savedEnvironmentIds.has(target.environmentId));
}

export interface FleetOfflineHost {
  readonly environmentId: string;
  readonly label: string;
}

export interface FleetHostPlan {
  readonly keep: readonly string[];
  readonly attach: readonly FleetAttachTarget[];
  readonly offline: readonly FleetOfflineHost[];
}

/** A pairing write belongs only to the run that is still signed in. */
export function fleetPairingWriteAllowed(input: {
  readonly active: boolean;
  readonly signedIn: boolean;
}): boolean {
  return input.active && input.signedIn;
}

/** The host has answered. A grant response alone is not a working environment. */
export function fleetHostSessionSettled(input: {
  readonly connected: boolean;
  readonly sessionId: string | null;
}): boolean {
  return input.connected && input.sessionId !== null && input.sessionId.length > 0;
}

/** Report the pass only when nothing is waiting on a pair, a retry, or a session. */
export function fleetAttachPassComplete(input: {
  readonly attachRemaining: number;
  readonly offline: number;
  readonly awaitingSession: number;
}): boolean {
  return input.attachRemaining === 0 && input.offline === 0 && input.awaitingSession === 0;
}

/** First hostname label of an https origin, such as `p1`, to name a host to the user. */
export function fleetHostLabel(origin: string): string | null {
  let url: URL;
  try {
    url = new URL(origin);
  } catch {
    return null;
  }
  if (url.protocol !== "https:") return null;
  const label = url.hostname.split(".")[0] ?? "";
  if (!/^[a-z0-9-]{1,32}$/.test(label)) return null;
  return label;
}

function sameHttpOrigin(left: string, right: string): boolean {
  try {
    return new URL(left).origin === new URL(right).origin;
  } catch {
    return false;
  }
}

/** The saved route's supervisor is still trying. A new grant would add another session. */
export function fleetSupervisorRecovering(phase: string | undefined): boolean {
  return phase === "connecting" || phase === "reconnecting" || phase === "recovering";
}

/** A failed grant can be planned again after this. A new sign-in does not wait. */
export const FLEET_GRANT_RETRY_MS = 45_000;

/** A pair that was saved is not minted again for this long, including after restart. */
export const FLEET_PERSISTED_HOLD_MS = 10 * 60 * 1000;

export interface FleetPersistedGrant {
  readonly environmentId: string;
  readonly origin: string;
  readonly persistedAtUnixMs: number;
}

/** What the planner can see. Active and failed entries stay in memory. Persisted entries can be reloaded. */
export interface FleetGrantLedger {
  readonly activeAttemptIds: ReadonlySet<string>;
  readonly persistedEnvironmentIds: ReadonlySet<string>;
  readonly failedAtUnixMs: ReadonlyMap<string, number>;
  readonly failureSignInGeneration: ReadonlyMap<string, number>;
  readonly nowUnixMs: number;
  readonly signInGeneration: number;
  readonly retryAfterMs?: number;
}

export type FleetGrantOutcome = "persisted" | "failed" | "cancelled";

export interface FleetGrantBooks {
  readonly active: ReadonlyMap<string, number>;
  readonly persisted: readonly FleetPersistedGrant[];
  readonly failedAtUnixMs: ReadonlyMap<string, number>;
  readonly failureSignInGeneration: ReadonlyMap<string, number>;
}

let signInGeneration = 0;

/** The generation of the latest successful sign-in. Pull-to-refresh does not change it. */
export function fleetSignInGeneration(): number {
  return signInGeneration;
}

/** Call after owner sign-in succeeds so a failed grant can run again immediately. */
export function noteFleetSignIn(): void {
  signInGeneration += 1;
}

/**
 * One run owns an in-flight grant. A second kick cannot take the same host
 * until that run settles or is released.
 */
export function fleetClaimGrantAttempt(input: {
  readonly active: ReadonlyMap<string, number>;
  readonly environmentId: string;
  readonly run: number;
}): { readonly claimed: boolean; readonly active: ReadonlyMap<string, number> } {
  const holder = input.active.get(input.environmentId);
  if (holder !== undefined && holder !== input.run) {
    return { claimed: false, active: input.active };
  }
  if (holder === input.run) return { claimed: true, active: input.active };
  const active = new Map(input.active);
  active.set(input.environmentId, input.run);
  return { claimed: true, active };
}

/**
 * Record the outcome only when this run still holds the host.
 * Cancel clears the attempt and does not remember a failure or a pair.
 */
export function fleetApplyGrantOutcome(input: {
  readonly books: FleetGrantBooks;
  readonly environmentId: string;
  readonly run: number;
  readonly outcome: FleetGrantOutcome;
  readonly origin: string;
  readonly nowUnixMs: number;
  readonly signInGeneration: number;
}): FleetGrantBooks {
  if (input.books.active.get(input.environmentId) !== input.run) return input.books;
  const active = new Map(input.books.active);
  active.delete(input.environmentId);
  if (input.outcome === "cancelled") {
    return {
      active,
      persisted: input.books.persisted,
      failedAtUnixMs: input.books.failedAtUnixMs,
      failureSignInGeneration: input.books.failureSignInGeneration,
    };
  }
  if (input.outcome === "failed") {
    const failedAtUnixMs = new Map(input.books.failedAtUnixMs);
    failedAtUnixMs.set(input.environmentId, input.nowUnixMs);
    const failureSignInGeneration = new Map(input.books.failureSignInGeneration);
    failureSignInGeneration.set(input.environmentId, input.signInGeneration);
    return {
      active,
      persisted: input.books.persisted.filter(
        (record) => record.environmentId !== input.environmentId,
      ),
      failedAtUnixMs,
      failureSignInGeneration,
    };
  }
  const failedAtUnixMs = new Map(input.books.failedAtUnixMs);
  failedAtUnixMs.delete(input.environmentId);
  const failureSignInGeneration = new Map(input.books.failureSignInGeneration);
  failureSignInGeneration.delete(input.environmentId);
  const persisted = input.books.persisted.filter(
    (record) => record.environmentId !== input.environmentId,
  );
  return {
    active,
    persisted: [
      ...persisted,
      {
        environmentId: input.environmentId,
        origin: input.origin,
        persistedAtUnixMs: input.nowUnixMs,
      },
    ],
    failedAtUnixMs,
    failureSignInGeneration,
  };
}

/** Drop in-flight attempts for a run that was cancelled or unmounted. Saved pairs stay. */
export function fleetReleaseGrantRun(books: FleetGrantBooks, run: number): FleetGrantBooks {
  let changed = false;
  const active = new Map<string, number>();
  for (const [environmentId, holder] of books.active) {
    if (holder === run) {
      changed = true;
      continue;
    }
    active.set(environmentId, holder);
  }
  if (!changed) return books;
  return { ...books, active };
}

/** Recent pairs only. The payload has no tokens. */
export function encodeFleetPersistedGrants(records: readonly FleetPersistedGrant[]): string {
  return JSON.stringify({
    version: 1,
    grants: records.map((record) => ({
      environmentId: record.environmentId,
      origin: record.origin,
      persistedAtUnixMs: record.persistedAtUnixMs,
    })),
  });
}

export function decodeFleetPersistedGrants(text: string): readonly FleetPersistedGrant[] {
  try {
    const parsed = JSON.parse(text) as unknown;
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return [];
    const grants = (parsed as { grants?: unknown }).grants;
    if (!Array.isArray(grants)) return [];
    const records: FleetPersistedGrant[] = [];
    for (const entry of grants) {
      if (entry === null || typeof entry !== "object" || Array.isArray(entry)) continue;
      const record = entry as Record<string, unknown>;
      if (
        typeof record.environmentId !== "string" ||
        record.environmentId.length === 0 ||
        typeof record.origin !== "string" ||
        record.origin.length === 0 ||
        typeof record.persistedAtUnixMs !== "number" ||
        !Number.isFinite(record.persistedAtUnixMs)
      ) {
        continue;
      }
      records.push({
        environmentId: record.environmentId,
        origin: record.origin,
        persistedAtUnixMs: record.persistedAtUnixMs,
      });
    }
    return records;
  } catch {
    return [];
  }
}

/** Ids whose saved grant is still inside the hold and still on the approved origin. */
export function fleetRecentPersistedIds(input: {
  readonly records: readonly FleetPersistedGrant[];
  readonly nowUnixMs: number;
  readonly approvedOrigins: ReadonlyMap<string, string>;
  readonly holdMs?: number;
}): ReadonlySet<string> {
  const hold = input.holdMs ?? FLEET_PERSISTED_HOLD_MS;
  const ids = new Set<string>();
  for (const record of input.records) {
    const approved = input.approvedOrigins.get(record.environmentId);
    if (approved === undefined || !sameHttpOrigin(approved, record.origin)) continue;
    if (input.nowUnixMs - record.persistedAtUnixMs >= hold) continue;
    ids.add(record.environmentId);
  }
  return ids;
}

/**
 * The write runs only when the check immediately before it still allows it.
 * A check that flipped during sign-in setup is a cancel, not a failed grant.
 */
export async function fleetPersistPairing(input: {
  readonly allowWrite: () => boolean;
  readonly signedIn: boolean;
  readonly write: () => Promise<boolean>;
}): Promise<FleetGrantOutcome> {
  if (!fleetPairingWriteAllowed({ active: input.allowWrite(), signedIn: input.signedIn })) {
    return "cancelled";
  }
  if (!input.allowWrite()) return "cancelled";
  const ok = await input.write();
  return ok ? "persisted" : "failed";
}

/**
 * Split hosts into keep, attach and offline. A live pair on its approved origin, an in-flight or recent
 * grant, a recovering supervisor and a pair waiting for its session are kept without a probe; a failed
 * grant waits out its cadence unless sign-in changed. Only a reachable new, disconnected or moved host attaches.
 */
export async function divideFleetHosts(input: {
  readonly targets: readonly FleetAttachTarget[];
  readonly savedEnvironmentIds: ReadonlySet<string>;
  readonly connectedEnvironmentIds: ReadonlySet<string>;
  readonly savedOrigins: ReadonlyMap<string, string>;
  readonly settlingEnvironmentIds?: ReadonlySet<string>;
  readonly connectionPhases?: ReadonlyMap<string, string>;
  readonly grantLedger?: FleetGrantLedger;
  readonly probe: (origin: string) => Promise<boolean>;
}): Promise<FleetHostPlan> {
  const keep: string[] = [];
  const attach: FleetAttachTarget[] = [];
  const offline: FleetOfflineHost[] = [];
  for (const target of input.targets) {
    const saved = input.savedEnvironmentIds.has(target.environmentId);
    const connected = input.connectedEnvironmentIds.has(target.environmentId);
    const recorded = input.savedOrigins.get(target.environmentId);
    const approvedHere = recorded === undefined || sameHttpOrigin(recorded, target.origin);
    const ledger = input.grantLedger;
    if (ledger !== undefined) {
      if (ledger.activeAttemptIds.has(target.environmentId)) {
        keep.push(target.environmentId);
        continue;
      }
      const failedAt = ledger.failedAtUnixMs.get(target.environmentId);
      if (failedAt !== undefined) {
        const failureGeneration = ledger.failureSignInGeneration.get(target.environmentId);
        const signInChanged =
          failureGeneration !== undefined && failureGeneration !== ledger.signInGeneration;
        const retryAfter = ledger.retryAfterMs ?? FLEET_GRANT_RETRY_MS;
        if (!signInChanged && ledger.nowUnixMs - failedAt < retryAfter) {
          keep.push(target.environmentId);
          continue;
        }
      }
      if (approvedHere && ledger.persistedEnvironmentIds.has(target.environmentId)) {
        keep.push(target.environmentId);
        continue;
      }
    }
    if (saved && connected && recorded !== undefined && sameHttpOrigin(recorded, target.origin)) {
      keep.push(target.environmentId);
      continue;
    }
    // Startup and backoff still belong to the existing supervisor.
    if (
      saved &&
      approvedHere &&
      fleetSupervisorRecovering(input.connectionPhases?.get(target.environmentId))
    ) {
      keep.push(target.environmentId);
      continue;
    }
    // The pair was just saved. Wait for the session instead of minting again.
    if (
      saved &&
      input.settlingEnvironmentIds?.has(target.environmentId) === true &&
      (recorded === undefined || sameHttpOrigin(recorded, target.origin))
    ) {
      keep.push(target.environmentId);
      continue;
    }
    if (!(await input.probe(target.origin))) {
      const label = fleetHostLabel(target.origin);
      if (label !== null) offline.push({ environmentId: target.environmentId, label });
      continue;
    }
    // The saved URL is not loaded yet. A live socket still does not need a new pair.
    if (saved && connected && recorded === undefined) {
      keep.push(target.environmentId);
      continue;
    }
    attach.push(target);
  }
  return { keep, attach, offline };
}

/**
 * Hosts that still need a grant. A saved computer that is not connected is
 * included so an update can restore it. A live connection is left alone.
 * This cannot tell an offline host from a disconnected one. Callers that can
 * probe the pairing route use `divideFleetHosts` instead.
 */
export function selectFleetHostsToAttach(
  targets: readonly FleetAttachTarget[],
  savedEnvironmentIds: ReadonlySet<string>,
  connectedEnvironmentIds: ReadonlySet<string>,
): readonly FleetAttachTarget[] {
  return targets.filter(
    (target) =>
      !savedEnvironmentIds.has(target.environmentId) ||
      !connectedEnvironmentIds.has(target.environmentId),
  );
}

/**
 * Pull one fleet target document out of a directory payload.
 * The bearer is never part of the document. A payload that also contains
 * some other array is accepted only when one array is a target list.
 */
export function fleetTargetDocumentFromText(text: string): string | null {
  const found: string[] = [];
  for (let index = 0; index < text.length; index += 1) {
    if (text[index] !== "[") continue;
    const end = balancedArrayEnd(text, index);
    if (end === null) continue;
    const candidate = text.slice(index, end + 1);
    const parsed = parseFleetTargets(candidate);
    if (parsed !== null && parsed.length > 0) found.push(JSON.stringify(parsed));
    index = end;
  }
  if (found.length !== 1) return null;
  return found[0] ?? null;
}

function balancedArrayEnd(text: string, open: number): number | null {
  let depth = 0;
  let quote = false;
  let escaped = false;
  for (let index = open; index < text.length; index += 1) {
    const char = text[index];
    if (quote) {
      if (escaped) escaped = false;
      else if (char === "\\") escaped = true;
      else if (char === '"') quote = false;
      continue;
    }
    if (char === '"') quote = true;
    else if (char === "[") depth += 1;
    else if (char === "]") {
      depth -= 1;
      if (depth === 0) return index;
    }
  }
  return null;
}

let configuredAttachService: AttachServiceConfig | null = null;

/** The installation's attach service, from its client bootstrap. Null turns attach off. */
export function configureFleetAttachService(config: AttachServiceConfig | null): void {
  configuredAttachService = config;
}

/** @deprecated Use `attachServiceUrl` from the attach-service adapter with its config. */
export function fleetAttachUrl(origin: string): string | null {
  return configuredAttachService === null
    ? null
    : attachServiceUrl(origin, configuredAttachService);
}

/** @deprecated Import from the attach-service adapter. */
export { pairingCodeFromAttach };

/** @deprecated Use `probeAttachService` from the attach-service adapter with its config. */
export async function probeFleetGrant(origin: string, fetchImpl: typeof fetch): Promise<boolean> {
  return configuredAttachService === null
    ? false
    : probeAttachService(origin, configuredAttachService, fetchImpl);
}

/** @deprecated Use `attachMissingHostsViaService` from the attach-service adapter with its config. */
export async function attachMissingFleetHostsViaGrant(
  input: Omit<Parameters<typeof attachMissingHostsViaService>[0], "config">,
): Promise<{ readonly paired: number; readonly pending: number }> {
  if (configuredAttachService === null) return { paired: 0, pending: 0 };
  return attachMissingHostsViaService({ ...input, config: configuredAttachService });
}
