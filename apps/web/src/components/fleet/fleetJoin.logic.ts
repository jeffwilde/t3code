import type { AttachedHost } from "@t3tools/client-runtime/fleet";
import { EnvironmentId } from "@t3tools/contracts";
import { parseFleetTargets } from "@t3tools/shared/fleetTopology";

/**
 * The fleet's hosts this client holds a live session to, each at its fleet origin from the fleet's
 * target list: the address the other hosts reach it by, never this client's own (often loopback)
 * route to it.
 */
export function attachedFleetHosts(
  targetDocument: string | null,
  connected: ReadonlyArray<string>,
): ReadonlyArray<AttachedHost> {
  if (targetDocument === null) return [];
  const live = new Set(connected);
  return (parseFleetTargets(targetDocument) ?? [])
    .filter((target) => live.has(target.environmentId))
    .map((target) => ({
      environmentId: EnvironmentId.make(target.environmentId),
      origin: target.origin,
    }))
    .toSorted((left, right) => left.environmentId.localeCompare(right.environmentId));
}

/** One join per set of attached hosts: the same hosts again need no new approval. */
export function joinKey(hosts: ReadonlyArray<AttachedHost>): string {
  return hosts.map((host) => `${host.environmentId} ${host.origin}`).join("\n");
}
