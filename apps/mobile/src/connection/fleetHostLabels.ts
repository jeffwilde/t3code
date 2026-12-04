import { fleetHostName } from "@t3tools/client-runtime/fleet";

/**
 * Saved hosts as a fleet names them: lowercase, as the hosts report themselves. A label saved from
 * an older host ("Macked", a Mac's Computer Name) reads "macked". It works on the stored JSON text,
 * before decoding, and touches only each saved target's `label`: profiles, credentials and tokens
 * are decoded values (Redacted, Option) that a generic object walk would break.
 */
export function withFleetHostLabels(raw: string): string {
  let document: unknown;
  try {
    document = JSON.parse(raw);
  } catch {
    return raw;
  }
  if (typeof document !== "object" || document === null) return raw;
  const targets = (document as { targets?: unknown }).targets;
  if (!Array.isArray(targets)) return raw;
  let changed = false;
  const next = targets.map((target: unknown) => {
    if (typeof target !== "object" || target === null) return target;
    const label = (target as { label?: unknown }).label;
    if (typeof label !== "string" || fleetHostName(label) === label) return target;
    changed = true;
    return { ...target, label: fleetHostName(label) };
  });
  return changed ? JSON.stringify({ ...document, targets: next }) : raw;
}
