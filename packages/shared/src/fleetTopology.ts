/**
 * The fleet members a client may connect to on its own: non-secret identities, never credentials.
 * The installation supplies them, through its client bootstrap or its fleet directory.
 */
type Target = { readonly environmentId: string; readonly origin: string };

/** The installation's pinned list. Undefined until a bootstrap supplies one. */
let pinnedFleetTargets: readonly Target[] | null | undefined;

/**
 * Targets learned from the fleet directory. Undefined keeps the pin.
 * Null means the directory answered and authorized nothing.
 */
let discoveredFleetTargets: readonly Target[] | null | undefined;

/** A bootstrap that does not parse authorizes nothing; null forgets the pin. */
export function applyPinnedFleetTargetDocument(raw: string | null): void {
  pinnedFleetTargets = raw === null ? undefined : parseFleetTargets(raw);
}

export function rememberDiscoveredFleetTargets(
  targets: readonly Target[] | null | undefined,
): void {
  discoveredFleetTargets = targets;
}

/**
 * A missing cache keeps the pin. A present cache that does not parse authorizes
 * nothing, including when the directory published an unreadable value.
 */
export function applyDiscoveredFleetTargetDocument(raw: string | null): void {
  if (raw === null) return;
  rememberDiscoveredFleetTargets(parseFleetTargets(raw));
}

export function parseFleetTargets(raw: string): readonly Target[] | null {
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!Array.isArray(value) || value.length > 128) return null;
  const targets: Target[] = [];
  for (const item of value) {
    if (!item || typeof item !== "object" || Array.isArray(item)) return null;
    const record = item as Record<string, unknown>;
    if (
      Object.keys(record).length !== 2 ||
      typeof record.environmentId !== "string" ||
      !record.environmentId.trim() ||
      typeof record.origin !== "string"
    )
      return null;
    let origin: URL;
    try {
      origin = new URL(record.origin);
    } catch {
      return null;
    }
    if (
      origin.protocol !== "https:" ||
      origin.username ||
      origin.password ||
      origin.pathname !== "/" ||
      origin.search ||
      origin.hash ||
      origin.origin !== record.origin
    )
      return null;
    if (
      targets.some(
        (target) =>
          target.environmentId === record.environmentId || target.origin === record.origin,
      )
    )
      return null;
    targets.push({ environmentId: record.environmentId, origin: record.origin });
  }
  return targets;
}

export function permitsFleetTarget(environmentId: string, origin: string): boolean {
  const targets =
    discoveredFleetTargets === undefined ? pinnedFleetTargets : discoveredFleetTargets;
  return (
    targets?.some((target) => target.environmentId === environmentId && target.origin === origin) ??
    false
  );
}
