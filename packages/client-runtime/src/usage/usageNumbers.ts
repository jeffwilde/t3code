/**
 * How Usage writes its numbers. Credits are whole and rounded down, dollars always carry two
 * decimals and a plain "$", percentages are whole and rounded down, durations show their two
 * largest units.
 */

const grouped = (locale: string | undefined, fractionDigits: number) =>
  new Intl.NumberFormat(locale, {
    minimumFractionDigits: fractionDigits,
    maximumFractionDigits: fractionDigits,
    useGrouping: true,
  });

/** The number in a provider's amount, such as "191920.1341132500" or "191920.13 credits". */
export function parseAmount(value: string | number | undefined | null): number | undefined {
  if (typeof value === "number") return Number.isFinite(value) ? value : undefined;
  if (typeof value !== "string") return undefined;
  const match = /-?\d[\d,]*(?:\.\d+)?/.exec(value);
  if (!match) return undefined;
  const parsed = Number(match[0].replaceAll(",", ""));
  return Number.isFinite(parsed) ? parsed : undefined;
}

/** "191,920": a whole number of credits, rounded down. */
export function formatCredits(
  value: string | number | undefined | null,
  locale?: string,
): string | undefined {
  const amount = parseAmount(value);
  if (amount === undefined) return undefined;
  return grouped(locale, 0).format(Math.max(0, Math.floor(amount)));
}

/** "$1,412.50": always "$" and two decimals, never "US$". */
export function formatDollars(amount: number, locale?: string): string {
  const cents = Math.round(amount * 100) / 100;
  const sign = cents < 0 ? "-" : "";
  return `${sign}$${grouped(locale, 2).format(Math.abs(cents))}`;
}

/** "31%" from the share left; "<1%" for a sliver; "0%" only when it is spent. */
export function formatPercentLeft(remaining: number): string {
  if (!Number.isFinite(remaining) || remaining <= 0) return "0%";
  if (remaining < 1) return "<1%";
  return `${Math.floor(Math.min(remaining, 100))}%`;
}

/** The share left of a window that reports the share used. */
export function percentLeft(usedPercent: number): number {
  return 100 - Math.max(0, Math.min(100, usedPercent));
}

const MINUTE = 60_000;
const UNITS = [
  { suffix: "d", ms: 24 * 60 * MINUTE },
  { suffix: "h", ms: 60 * MINUTE },
  { suffix: "m", ms: MINUTE },
] as const;

/** "5d 4h", "3h 12m", "12m": the two largest units, rounded down. */
export function formatDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms < MINUTE) return "<1m";
  let rest = Math.floor(ms);
  const parts: string[] = [];
  for (const unit of UNITS) {
    const count = Math.floor(rest / unit.ms);
    rest -= count * unit.ms;
    if (count > 0 || parts.length > 0) parts.push(`${count}${unit.suffix}`);
    if (parts.length === 2) break;
  }
  // "2d 0h" reads as "2d".
  return parts.filter((part, index) => index === 0 || !part.startsWith("0")).join(" ");
}

/** Money as the spec writes it: "$412.50"; another currency keeps its own sign. */
export function formatMoney(amount: number, currency?: string, locale?: string) {
  const code = currency?.trim().toUpperCase();
  if (code === undefined || code === "" || code === "USD") return formatDollars(amount, locale);
  try {
    return new Intl.NumberFormat(locale, {
      style: "currency",
      currency: code,
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    }).format(amount);
  } catch {
    return `${formatDollars(amount, locale).slice(1)} ${code}`;
  }
}

const TOKEN_UNITS = [
  { suffix: "B", size: 1e9 },
  { suffix: "M", size: 1e6 },
  { suffix: "K", size: 1e3 },
] as const;

/** "4.2M", "860K", "12B": one decimal below 100 of a unit, never a trailing ".0". */
export function formatTokenCount(tokens: number): string {
  const value = Math.max(0, tokens);
  for (const { suffix, size } of TOKEN_UNITS) {
    // Rounded first, so 999,960 reads 1M rather than 1000K.
    const scaled = Math.round((value / size) * 10) / 10;
    if (scaled >= 1) {
      const text = scaled >= 100 ? String(Math.round(scaled)) : String(scaled);
      return `${text}${suffix}`;
    }
  }
  return String(Math.round(value));
}
