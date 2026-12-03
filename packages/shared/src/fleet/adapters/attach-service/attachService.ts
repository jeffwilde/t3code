/**
 * The attach service: a sidecar beside each host's T3 origin that trades an owner assertion for a
 * one-time T3 pairing code. Where it listens comes from the installation's pairing config.
 */
import type { FleetAttachTarget, FleetGrantOutcome } from "../../../fleetAttach.ts";

export interface AttachServiceConfig {
  /** The port the service listens on, on the member's own hostname. */
  readonly port: string;
  readonly path: string;
  /** When set, only member origins on this port can be attached. */
  readonly originPort?: string;
  /** When set, only member hostnames ending in this suffix can be attached. */
  readonly hostnameSuffix?: string;
}

const CONFIG_KEYS = new Set(["port", "path", "originPort", "hostnameSuffix"]);
const PATH = /^\/[A-Za-z0-9._~/-]{0,255}$/;
const HOSTNAME_SUFFIX = /^\.[a-z0-9-]{1,63}(\.[a-z0-9-]{1,63})+$/;

function validPort(value: unknown): value is string {
  if (typeof value !== "string" || !/^[1-9][0-9]{0,4}$/.test(value)) return false;
  return Number(value) <= 65_535;
}

/** Returns null for anything but a complete, non-secret service location. */
export function parseAttachServiceConfig(value: unknown): AttachServiceConfig | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  if (Object.keys(record).some((key) => !CONFIG_KEYS.has(key))) return null;
  if (!validPort(record.port)) return null;
  if (typeof record.path !== "string" || !PATH.test(record.path) || record.path.includes("//")) {
    return null;
  }
  if (record.originPort !== undefined && !validPort(record.originPort)) return null;
  if (
    record.hostnameSuffix !== undefined &&
    (typeof record.hostnameSuffix !== "string" || !HOSTNAME_SUFFIX.test(record.hostnameSuffix))
  ) {
    return null;
  }
  return {
    port: record.port,
    path: record.path,
    ...(record.originPort === undefined ? {} : { originPort: record.originPort }),
    ...(record.hostnameSuffix === undefined
      ? {}
      : { hostnameSuffix: record.hostnameSuffix as string }),
  };
}

/** The attach endpoint beside a member's T3 origin, or null when that origin is not attachable. */
export function attachServiceUrl(origin: string, config: AttachServiceConfig): string | null {
  let url: URL;
  try {
    url = new URL(origin);
  } catch {
    return null;
  }
  if (
    url.protocol !== "https:" ||
    url.username !== "" ||
    url.password !== "" ||
    url.pathname !== "/" ||
    url.search !== "" ||
    url.hash !== "" ||
    (config.originPort !== undefined && (url.port || "443") !== config.originPort) ||
    (config.hostnameSuffix !== undefined && !url.hostname.endsWith(config.hostnameSuffix))
  ) {
    return null;
  }
  url.port = config.port;
  url.pathname = config.path;
  return url.toString();
}

/** Read the one-time code only when the service echoed the same T3 origin. */
export function pairingCodeFromAttach(origin: string, body: unknown): string | null {
  if (body === null || typeof body !== "object" || Array.isArray(body)) return null;
  const record = body as Record<string, unknown>;
  if (record.origin !== origin || typeof record.pairingUrl !== "string") return null;
  let url: URL;
  let expected: URL;
  try {
    url = new URL(record.pairingUrl);
    expected = new URL(origin);
  } catch {
    return null;
  }
  if (
    url.origin !== expected.origin ||
    url.pathname !== "/pair" ||
    !url.hash.startsWith("#token=")
  ) {
    return null;
  }
  let token: string;
  try {
    token = decodeURIComponent(url.hash.slice("#token=".length));
  } catch {
    return null;
  }
  if (token.length < 8 || token.length > 512 || /\s/.test(token)) return null;
  return token;
}

function requestSignal(timeoutMs: number): AbortSignal {
  if (typeof AbortSignal.timeout === "function") return AbortSignal.timeout(timeoutMs);
  const controller = new AbortController();
  // @effect-diagnostics-next-line globalTimers:off -- React Native has no AbortSignal.timeout.
  setTimeout(() => controller.abort(), timeoutMs);
  return controller.signal;
}

/** The service is up only when it refuses an anonymous request. A dead socket is offline. */
export async function probeAttachService(
  origin: string,
  config: AttachServiceConfig,
  fetchImpl: typeof fetch,
): Promise<boolean> {
  const attach = attachServiceUrl(origin, config);
  if (attach === null) return false;
  try {
    const response = await fetchImpl(attach, {
      method: "POST",
      redirect: "error",
      signal: requestSignal(2_000),
    });
    return response.status === 401;
  } catch {
    return false;
  }
}

/**
 * Mint a pairing code for each unsaved host and hand the pairing URL to the client.
 * A failed grant is pending, not a saved connection. Codes are not returned.
 * `claim` runs immediately before the POST. A false claim belongs to another kick:
 * it is pending and is not settled. `settle` classifies 503, a rejected pair, and cancel.
 */
export async function attachMissingHostsViaService(input: {
  readonly config: AttachServiceConfig;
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
  const missing = input.targets.filter(
    (target) => !input.savedEnvironmentIds.has(target.environmentId),
  );
  for (const target of missing) {
    if (input.claim !== undefined && !input.claim(target.environmentId)) {
      pending += 1;
      continue;
    }
    const attach = attachServiceUrl(target.origin, input.config);
    if (attach === null) {
      fail(target.environmentId);
      continue;
    }
    let response: Response;
    try {
      response = await input.fetchImpl(attach, {
        method: "POST",
        redirect: "error",
        signal: requestSignal(8_000),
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
