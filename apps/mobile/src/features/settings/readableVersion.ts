/**
 * "0.1.14 nightly, Dec 3" from a build id such as "0.1.14-nightly.20261203.5637+fleet.0f68ccd15e".
 * Anything else is shown as it is.
 */
export function readableVersion(version: string, locale: string): string {
  const match = /^(\d+\.\d+\.\d+)-([a-z]+)\.(\d{4})(\d{2})(\d{2})\b/.exec(version);
  if (match === null) return version.split("+")[0]!;
  const [, base, channel, year, month, day] = match;
  const date = new Date(Date.UTC(Number(year), Number(month) - 1, Number(day)));
  const when = new Intl.DateTimeFormat(locale, {
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  }).format(date);
  return `${base} ${channel}, ${when}`;
}
