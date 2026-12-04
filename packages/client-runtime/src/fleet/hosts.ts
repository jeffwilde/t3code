import type { EnvironmentId, FleetHostRecord } from "@t3tools/contracts";

/**
 * Hosts whose RoboCode build differs from the one most hosts run. Nothing stands out while the
 * hosts are split evenly, or fewer than two have reported.
 */
export function hostsOnOtherVersions(
  records: ReadonlyArray<Pick<FleetHostRecord, "environmentId" | "serverVersion">>,
): ReadonlySet<EnvironmentId> {
  const counts = new Map<string, number>();
  for (const record of records) {
    counts.set(record.serverVersion, (counts.get(record.serverVersion) ?? 0) + 1);
  }
  const [first, second] = [...counts.entries()].sort((left, right) => right[1] - left[1]);
  if (first === undefined || second === undefined || first[1] === second[1]) return new Set();
  return new Set(
    records
      .filter((record) => record.serverVersion !== first[0])
      .map((record) => record.environmentId),
  );
}

/**
 * "0.1.14 nightly, Dec 3" from a build id such as "0.1.14-nightly.20261203.5637+fleet.0f68ccd15e".
 * Anything else is shown as it is, without its build suffix.
 */
export function readableVersion(version: string, locale: string): string {
  const match = /^(\d+\.\d+\.\d+)-([a-z]+)\.(\d{4})(\d{2})(\d{2})\b/.exec(version);
  if (match === null) return version.split("+")[0]!;
  const [, base, channel, year, month, day] = match;
  // @effect-diagnostics-next-line globalDate:off - A build date formatted for display, outside any Effect.
  const date = new Date(Date.UTC(Number(year), Number(month) - 1, Number(day)));
  const when = new Intl.DateTimeFormat(locale, {
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  }).format(date);
  return `${base} ${channel}, ${when}`;
}
