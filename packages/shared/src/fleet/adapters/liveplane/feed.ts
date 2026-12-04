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
 * Read the first frame of the subscription over the Connect streaming JSON protocol, then stop.
 * Null on any transport, status or stream error, so the caller falls back to its pin. The
 * first frame is the bootstrap page with the exact keys; record values arrive as base64 bytes
 * and are returned decoded. An unframed 200 body is returned as is.
 */
export async function readFleetFeedText(input: {
  readonly subscription: FleetFeedSubscription;
  readonly fetchImpl: typeof fetch;
  readonly signal?: AbortSignal;
}): Promise<string | null> {
  const endpoint = input.subscription.accessRequest.audience.replace(/\/$/, "");
  const request = new TextEncoder().encode(
    JSON.stringify({
      stateSet: input.subscription.body.stateSet,
      selector: { exactKeys: input.subscription.body.selector.exactKeys, keyPrefixes: [] },
    }),
  );
  const envelope = new Uint8Array(5 + request.byteLength);
  new DataView(envelope.buffer).setUint32(1, request.byteLength);
  envelope.set(request, 5);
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
        body: envelope,
      },
    );
    if (!response.ok) return null;
    if (!(response.headers.get("content-type") ?? "").startsWith("application/connect+json")) {
      return await response.text();
    }
    const reader = response.body?.getReader();
    if (reader === undefined) return null;
    let buffered = new Uint8Array(0);
    try {
      for (;;) {
        if (buffered.byteLength >= 5) {
          const flags = buffered[0] ?? 0;
          const length = new DataView(buffered.buffer, buffered.byteOffset).getUint32(1);
          if (length > 4 * 1024 * 1024) return null;
          if (buffered.byteLength >= 5 + length) {
            // Flag 2 ends the stream: a refusal or an end before any page.
            if ((flags & 0x02) !== 0) return null;
            return feedFrameText(new TextDecoder().decode(buffered.subarray(5, 5 + length)));
          }
        }
        const chunk = await reader.read();
        if (chunk.done) return null;
        const next = new Uint8Array(buffered.byteLength + chunk.value.byteLength);
        next.set(buffered);
        next.set(chunk.value, buffered.byteLength);
        buffered = next;
      }
    } finally {
      // The feed stays open for changes; one page is all a client needs here.
      void reader.cancel().catch(() => undefined);
    }
  } catch {
    return null;
  }
}

/** The decoded record values in one feed frame, or the frame itself when it holds none. */
function feedFrameText(frame: string): string {
  let parsed: unknown;
  try {
    parsed = JSON.parse(frame);
  } catch {
    return frame;
  }
  const values: string[] = [];
  const visit = (value: unknown): void => {
    if (Array.isArray(value)) {
      for (const item of value) visit(item);
      return;
    }
    if (!value || typeof value !== "object") return;
    for (const [key, item] of Object.entries(value)) {
      if (key === "canonicalValue" && typeof item === "string") {
        const decoded = decodeBase64Text(item);
        if (decoded !== null) values.push(decoded);
      } else {
        visit(item);
      }
    }
  };
  visit(parsed);
  // A page's evidence repeats each record it proves; one value seen twice is still one value.
  return values.length === 0 ? frame : [...new Set(values)].join("\n");
}

function decodeBase64Text(value: string): string | null {
  try {
    const binary = atob(value);
    const bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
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
