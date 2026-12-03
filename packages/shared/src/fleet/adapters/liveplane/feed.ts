/**
 * Read the fleet directory through a Liveplane FeedService. The reference comes from the
 * installation; the bearer stays in the Authorization header and is never a request field.
 * A missing feed falls back to the installation's pinned list. An unreadable feed does not.
 */
import { fleetTargetDocumentFromText } from "../../../fleetAttach.ts";
import { parseFleetTargets } from "../../../fleetTopology.ts";

const IDENTIFIER = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;

export interface FleetLiveplaneRef {
  readonly governingAuthorityId: string;
  readonly liveplaneId: string;
  readonly stateSetId: string;
  readonly audience: string;
  readonly exactKeys: readonly string[];
}

export interface FleetFeedSubscription {
  readonly service: "liveplane.feed.v1.FeedService";
  readonly method: "Subscribe";
  readonly route: "/v1/feed";
  readonly subscribeHeader: "liveplane-subscribe-request";
  readonly body: {
    readonly stateSet: {
      readonly liveplane: {
        readonly governingAuthorityId: string;
        readonly liveplaneId: string;
      };
      readonly stateSetId: string;
    };
    readonly selector: {
      readonly exactKeys: readonly string[];
    };
  };
  readonly authorization: string;
  readonly accessRequest: {
    readonly audience: string;
    readonly operation: "state.feed";
    readonly governingAuthorityId: string;
    readonly liveplaneId: string;
    readonly stateSetId: string;
    readonly keys: readonly string[];
    readonly nowUnixMs: number;
  };
}

function httpsOrigin(value: string): boolean {
  try {
    const url = new URL(value);
    return (
      url.protocol === "https:" &&
      url.origin === value &&
      url.username === "" &&
      url.password === "" &&
      url.pathname === "/" &&
      url.search === "" &&
      url.hash === ""
    );
  } catch {
    return false;
  }
}

function identifier(value: unknown): value is string {
  return typeof value === "string" && IDENTIFIER.test(value);
}

/** Returns null for an empty value and rejects any other malformed document. */
export function parseFleetLiveplaneRef(raw: string): FleetLiveplaneRef | null {
  if (raw.trim() === "") return null;
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return null;
  }
  return fleetLiveplaneRefFromValue(value);
}

/** The same check for a reference already parsed, as an installation file carries it. */
export function fleetLiveplaneRefFromValue(value: unknown): FleetLiveplaneRef | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  if (
    Object.keys(record).length !== 5 ||
    !identifier(record.governingAuthorityId) ||
    !identifier(record.liveplaneId) ||
    !identifier(record.stateSetId) ||
    typeof record.audience !== "string" ||
    !httpsOrigin(record.audience) ||
    !Array.isArray(record.exactKeys) ||
    record.exactKeys.length < 1 ||
    record.exactKeys.length > 32 ||
    !record.exactKeys.every((key) => identifier(key))
  ) {
    return null;
  }
  const exactKeys = record.exactKeys as readonly string[];
  if (new Set(exactKeys).size !== exactKeys.length) return null;
  return {
    governingAuthorityId: record.governingAuthorityId,
    liveplaneId: record.liveplaneId,
    stateSetId: record.stateSetId,
    audience: record.audience,
    exactKeys,
  };
}

export function prepareFleetFeedSubscription(input: {
  readonly ref: FleetLiveplaneRef;
  readonly bearer: string;
  readonly nowUnixMs: number;
}): FleetFeedSubscription | null {
  if (!Number.isSafeInteger(input.nowUnixMs) || input.nowUnixMs < 0) return null;
  if (
    input.bearer.length < 16 ||
    input.bearer.length > 4096 ||
    input.bearer.trim() !== input.bearer ||
    /\s/.test(input.bearer)
  ) {
    return null;
  }
  const body = {
    stateSet: {
      liveplane: {
        governingAuthorityId: input.ref.governingAuthorityId,
        liveplaneId: input.ref.liveplaneId,
      },
      stateSetId: input.ref.stateSetId,
    },
    selector: { exactKeys: input.ref.exactKeys },
  };
  const accessRequest = {
    audience: input.ref.audience,
    operation: "state.feed" as const,
    governingAuthorityId: input.ref.governingAuthorityId,
    liveplaneId: input.ref.liveplaneId,
    stateSetId: input.ref.stateSetId,
    keys: input.ref.exactKeys,
    nowUnixMs: input.nowUnixMs,
  };
  const serialized = JSON.stringify({ body, accessRequest });
  if (serialized.includes(input.bearer)) return null;
  return {
    service: "liveplane.feed.v1.FeedService",
    method: "Subscribe",
    route: "/v1/feed",
    subscribeHeader: "liveplane-subscribe-request",
    body,
    authorization: `Bearer ${input.bearer}`,
    accessRequest,
  };
}

/**
 * One unary read of the subscribed keys over the Connect JSON protocol. Null on any transport
 * or status failure, so the caller falls back to its pin; the text of a 200 is returned as is.
 */
export async function readFleetFeedText(input: {
  readonly subscription: FleetFeedSubscription;
  readonly fetchImpl: typeof fetch;
  readonly signal?: AbortSignal;
}): Promise<string | null> {
  const endpoint = input.subscription.accessRequest.audience.replace(/\/$/, "");
  try {
    const response = await input.fetchImpl(
      `${endpoint}/${input.subscription.service}/${input.subscription.method}`,
      {
        method: "POST",
        redirect: "error",
        ...(input.signal === undefined ? {} : { signal: input.signal }),
        headers: {
          authorization: input.subscription.authorization,
          "content-type": "application/connect+json",
          "connect-protocol-version": "1",
        },
        body: JSON.stringify({
          stateSet: input.subscription.body.stateSet,
          selector: { exactKeys: input.subscription.body.selector.exactKeys, keyPrefixes: [] },
        }),
      },
    );
    if (!response.ok) return null;
    return await response.text();
  } catch {
    return null;
  }
}

/** The member target list in a feed payload, as `resolveFleetTargets` expects it from `readKey`. */
export async function readFleetFeedTargets(input: {
  readonly subscription: FleetFeedSubscription;
  readonly fetchImpl: typeof fetch;
  readonly signal?: AbortSignal;
}): Promise<string | null> {
  const text = await readFleetFeedText(input);
  return text === null ? null : fleetTargetDocumentFromText(text);
}

export interface ResolvedFleetTargets {
  readonly source: "pin" | "feed";
  readonly targets: ReturnType<typeof parseFleetTargets>;
}

/**
 * Prefer one exact-key feed value. Transport failure uses the pin.
 * A present value that is not a target list authorizes nothing.
 */
export async function resolveFleetTargets(input: {
  readonly pinnedJson: string;
  readonly ref: FleetLiveplaneRef | null;
  readonly bearer: string | null;
  readonly nowUnixMs: number;
  readonly readKey: (subscription: FleetFeedSubscription) => Promise<string | null>;
}): Promise<ResolvedFleetTargets> {
  const pinned = parseFleetTargets(input.pinnedJson);
  if (input.ref === null || input.bearer === null) return { source: "pin", targets: pinned };
  const subscription = prepareFleetFeedSubscription({
    ref: input.ref,
    bearer: input.bearer,
    nowUnixMs: input.nowUnixMs,
  });
  if (subscription === null) return { source: "pin", targets: pinned };
  let value: string | null;
  try {
    value = await input.readKey(subscription);
  } catch {
    return { source: "pin", targets: pinned };
  }
  if (value === null) return { source: "pin", targets: pinned };
  return { source: "feed", targets: parseFleetTargets(value) };
}
