/**
 * Turn a fleet T3 origin into the attach grant beside it, and read the
 * one-time pairing code only when that grant echoes the same origin.
 */
import { parseFleetTargets } from "./fleetTopology.ts";

export interface FleetAttachTarget {
  readonly environmentId: string;
  readonly origin: string;
}

/** Bound a fleet request so a quiet host cannot leave the account page on "Connecting". */
export function fleetRequestSignal(timeoutMs = 8_000): AbortSignal {
  if (typeof AbortSignal.timeout === "function") return AbortSignal.timeout(timeoutMs);
  const controller = new AbortController();
  setTimeout(() => controller.abort(), timeoutMs);
  return controller.signal;
}

/** The attach grant listens on the tailnet port beside the existing T3 origin. */
export function fleetAttachUrl(origin: string): string | null {
  let url: URL;
  try {
    url = new URL(origin);
  } catch {
    return null;
  }
  if (
    url.protocol !== "https:" ||
    url.port !== "8445" ||
    !url.hostname.endsWith(".bee-lime.ts.net") ||
    url.username !== "" ||
    url.password !== "" ||
    url.pathname !== "/" ||
    url.search !== "" ||
    url.hash !== ""
  ) {
    return null;
  }
  url.port = "8446";
  url.pathname = "/v1/fleet/attach";
  return url.toString();
}

/** Read the one-time code only when the grant echoed the same T3 origin. */
export function pairingCodeFromAttach(origin: string, body: unknown): string | null {
  if (body === null || typeof body !== "object" || Array.isArray(body)) return null;
  const record = body as Record<string, unknown>;
  if (record.origin !== origin || typeof record.pairingUrl !== "string") return null;
  let url: URL;
  try {
    url = new URL(record.pairingUrl);
  } catch {
    return null;
  }
  let expected: URL;
  try {
    expected = new URL(origin);
  } catch {
    return null;
  }
  if (url.origin !== expected.origin || url.pathname !== "/pair" || !url.hash.startsWith("#token=")) {
    return null;
  }
  let token = "";
  try {
    token = decodeURIComponent(url.hash.slice("#token=".length));
  } catch {
    return null;
  }
  if (token.length < 8 || token.length > 512 || /\s/.test(token)) return null;
  return token;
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

/** Short tailnet name, such as `p1`, for a host the grant URL accepts. */
export function fleetHostLabel(origin: string): string | null {
  if (fleetAttachUrl(origin) === null) return null;
  const label = new URL(origin).hostname.split(".")[0] ?? "";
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

/** Call after Robo sign-in succeeds so a failed grant can run again immediately. */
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
 * Keep a verified fresh live pair before asking the attach grant for anything.
 * A working T3 socket on the approved origin stays kept when that grant is down,
 * and the grant is not probed. Repair a reachable host that is new, disconnected,
 * or saved at a different origin. An unreachable host is named and not re-paired.
 * A host that just paired and is waiting for its session is kept without another mint.
 * A saved approved route whose supervisor is reconnecting is kept too. Repair a
 * stale origin, or a route whose phase is a real failure. An in-flight attempt
 * and a recent persisted pair are kept. A failed attempt waits out its cadence
 * unless sign-in has changed.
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
    if (
      saved &&
      connected &&
      recorded !== undefined &&
      sameHttpOrigin(recorded, target.origin)
    ) {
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

/** The grant is up only when it refuses an anonymous request. A dead socket is offline. */
export async function probeFleetGrant(origin: string, fetchImpl: typeof fetch): Promise<boolean> {
  const attach = fleetAttachUrl(origin);
  if (attach === null) return false;
  try {
    const response = await fetchImpl(attach, {
      method: "POST",
      redirect: "error",
      signal: fleetRequestSignal(2_000),
    });
    return response.status === 401;
  } catch {
    return false;
  }
}

/**
 * Hosts that still need a grant. A saved computer that is not connected is
 * included so an update can restore it. A live connection is left alone.
 * This cannot tell an offline host from a disconnected one. Callers that can
 * probe the grant use `divideFleetHosts` instead.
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
 * Pull one fleet target document out of a Liveplane payload.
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

/**
 * Mint a pairing code for each unsaved host and hand the pairing URL to the client.
 * A failed grant is pending, not a saved connection. Codes are not returned.
 * `claim` runs immediately before the POST. A false claim belongs to another kick:
 * it is pending and is not settled. `settle` classifies 503, a rejected pair, and cancel.
 */
export async function attachMissingFleetHostsViaGrant(input: {
  readonly accessToken: string;
  readonly targets: readonly FleetAttachTarget[];
  readonly savedEnvironmentIds: ReadonlySet<string>;
  readonly fetchImpl: typeof fetch;
  readonly claim?: (environmentId: string) => boolean;
  readonly settle?: (environmentId: string, outcome: FleetGrantOutcome) => void;
  readonly pair: (pairingUrl: string, environmentId: string) => Promise<boolean | "cancelled">;
}): Promise<{ readonly paired: number; readonly pending: number }> {
  if (input.accessToken.length < 20 || /\s/.test(input.accessToken)) {
    return { paired: 0, pending: 0 };
  }
  let paired = 0;
  let pending = 0;
  const fail = (environmentId: string) => {
    input.settle?.(environmentId, "failed");
    pending += 1;
  };
  for (const target of selectMissingFleetHosts(input.targets, input.savedEnvironmentIds)) {
    if (input.claim !== undefined && !input.claim(target.environmentId)) {
      pending += 1;
      continue;
    }
    const attach = fleetAttachUrl(target.origin);
    if (attach === null) {
      fail(target.environmentId);
      continue;
    }
    let response: Response;
    try {
      response = await input.fetchImpl(attach, {
        method: "POST",
        redirect: "error",
        signal: fleetRequestSignal(),
        headers: { authorization: `Bearer ${input.accessToken}` },
      });
    } catch {
      fail(target.environmentId);
      continue;
    }
    if (!response.ok) {
      fail(target.environmentId);
      continue;
    }
    let body: unknown;
    try {
      body = await response.json();
    } catch {
      fail(target.environmentId);
      continue;
    }
    const code = pairingCodeFromAttach(target.origin, body);
    const record = body as { pairingUrl?: unknown };
    if (code === null || typeof record.pairingUrl !== "string") {
      fail(target.environmentId);
      continue;
    }
    const wrote = await input.pair(record.pairingUrl, target.environmentId);
    if (wrote === "cancelled") {
      input.settle?.(target.environmentId, "cancelled");
      pending += 1;
      continue;
    }
    if (wrote === true) {
      input.settle?.(target.environmentId, "persisted");
      paired += 1;
    } else {
      fail(target.environmentId);
    }
  }
  return { paired, pending };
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
