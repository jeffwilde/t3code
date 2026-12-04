import { fleetHostName } from "@t3tools/client-runtime/fleet";

/**
 * Saved hosts as a fleet names them: lowercase, as the hosts report themselves. A label saved
 * from an older host ("Macked", a Mac's Computer Name) reads "macked". Only connection targets'
 * labels change; everything else in the saved document stays as it is.
 */
export function withFleetHostLabels<T>(document: T): T {
  const walk = (value: unknown, key: string | undefined): unknown => {
    if (Array.isArray(value)) return value.map((item) => walk(item, undefined));
    if (value === null || typeof value !== "object") return value;
    const entries = Object.entries(value as Record<string, unknown>).map(([name, child]) => [
      name,
      key === "target" && name === "label" && typeof child === "string"
        ? fleetHostName(child)
        : walk(child, name),
    ]);
    return Object.fromEntries(entries);
  };
  return walk(document, undefined) as T;
}
