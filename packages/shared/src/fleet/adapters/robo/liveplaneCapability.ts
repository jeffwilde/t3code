/**
 * The Liveplane accepts only its own capabilities, not Robo tokens. Robo trades the owner's
 * access token (`POST <issuer>/v1/liveplane/capability`) for a short-lived feed capability,
 * which is the directory read's bearer. One is kept per access token until shortly before it
 * expires; any failure is null, so the caller falls back to its pinned hosts.
 */
const ROUTE = "/v1/liveplane/capability";
/** Exchange again this long before expiry, so a read never starts with a capability about to lapse. */
const MARGIN_MS = 60_000;

let cached: {
  readonly issuer: string;
  readonly accessToken: string;
  readonly capability: string;
  readonly expiresAtUnixMs: number;
} | null = null;

export async function roboLiveplaneCapability(input: {
  readonly issuer: string;
  readonly accessToken: string;
  readonly fetchImpl: typeof fetch;
  readonly nowUnixMs: number;
  readonly signal?: AbortSignal;
}): Promise<string | null> {
  if (
    cached !== null &&
    cached.issuer === input.issuer &&
    cached.accessToken === input.accessToken &&
    cached.expiresAtUnixMs - MARGIN_MS > input.nowUnixMs
  ) {
    return cached.capability;
  }
  cached = null;
  let body: unknown;
  try {
    const response = await input.fetchImpl(`${input.issuer.replace(/\/$/, "")}${ROUTE}`, {
      method: "POST",
      redirect: "error",
      ...(input.signal === undefined ? {} : { signal: input.signal }),
      headers: { authorization: `Bearer ${input.accessToken}` },
    });
    if (!response.ok) return null;
    body = await response.json();
  } catch {
    return null;
  }
  if (!body || typeof body !== "object") return null;
  const { capability, expiresAtUnixMs } = body as Record<string, unknown>;
  if (
    typeof capability !== "string" ||
    capability.length < 16 ||
    capability.length > 4096 ||
    /\s/.test(capability) ||
    typeof expiresAtUnixMs !== "number" ||
    !Number.isSafeInteger(expiresAtUnixMs) ||
    expiresAtUnixMs - MARGIN_MS <= input.nowUnixMs
  ) {
    return null;
  }
  cached = {
    issuer: input.issuer,
    accessToken: input.accessToken,
    capability,
    expiresAtUnixMs,
  };
  return capability;
}

/** Forget the cached capability (sign-out, tests). */
export function forgetRoboLiveplaneCapability(): void {
  cached = null;
}
