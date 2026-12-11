import {
  PROVIDER_DISPLAY_NAMES,
  type ServerProviderResetCredits,
  type ServerProviderUsageWindow,
} from "@t3tools/contracts";
import type { LimitPool, LimitPoolWindow } from "@t3tools/shared/usageLimits";

/** Codex's `credits.balance` window (codexUsageLimits.ts on the server). */
export const CODEX_CREDITS_WINDOW_ID = "codex-credits";

/** Agents always read in this order; any other agent follows, by name. */
const LIMIT_AGENT_ORDER = ["claudeAgent", "codex", "grok", "mistral", "opencode", "pi"];

/** The agent's own name: "Grok Build", never the driver id "grok". */
export const limitAgentLabel = (driver: string): string =>
  PROVIDER_DISPLAY_NAMES[driver as keyof typeof PROVIDER_DISPLAY_NAMES] ?? driver;

/** Limit groups in the fixed agent order, whatever the hosts reported first. */
export function sortLimitPools<P extends Pick<LimitPool, "driver">>(
  pools: readonly P[],
): readonly P[] {
  const rank = (driver: string) => {
    const index = LIMIT_AGENT_ORDER.indexOf(driver);
    return index === -1 ? LIMIT_AGENT_ORDER.length : index;
  };
  return [...pools].sort(
    (left, right) =>
      rank(left.driver) - rank(right.driver) ||
      limitAgentLabel(left.driver).localeCompare(limitAgentLabel(right.driver)),
  );
}

/**
 * Whole credits in Codex's balance: "191920.1341132500 credits" (or a number) is 191,920. Credits
 * are not money; they extend usage beyond the plan limits.
 */
export function creditsCount(
  window: Pick<ServerProviderUsageWindow, "remainingAmount"> | null | undefined,
): number | undefined {
  const raw = window?.remainingAmount;
  const value =
    typeof raw === "number" ? raw : Number.parseFloat(String(raw ?? "").replace(/,/g, ""));
  return Number.isFinite(value) ? Math.max(0, Math.floor(value)) : undefined;
}

/**
 * The banked resets a window may show. They belong to the plan's own limits; the API credit line
 * (a balance with its own expiry) has none.
 */
export function windowResetCredits(
  account: { readonly limits: { readonly resetCredits?: ServerProviderResetCredits | undefined } },
  window: Pick<ServerProviderUsageWindow, "id" | "routeId">,
): ServerProviderResetCredits | undefined {
  return window.routeId === "included-api" || window.id === "included-api"
    ? undefined
    : account.limits.resetCredits;
}

/** When the API credit line in this pool expires (its own date), or undefined for any other pool. */
export function creditExpiry(pool: Pick<LimitPoolWindow, "members">): number | undefined {
  const times = pool.members
    .filter(({ window }) => window.routeId === "included-api" || window.id === "included-api")
    .map(({ window }) => (window.resetsAt === undefined ? Number.NaN : Date.parse(window.resetsAt)))
    .filter(Number.isFinite);
  return times.length > 0 ? Math.min(...times) : undefined;
}

/** "Full limit resets: 1, expires Dec 26": banked resets across accounts, and the soonest expiry. */
export function limitResetsSummary(
  credits: ReadonlyArray<ServerProviderResetCredits | undefined>,
): { readonly count: number; readonly expiresAt: number | undefined } | undefined {
  let count = 0;
  const expiries: number[] = [];
  for (const credit of credits) {
    if (credit === undefined || credit.availableCount <= 0) continue;
    count += credit.availableCount;
    for (const iso of credit.expiresAt ?? (credit.nextExpiresAt ? [credit.nextExpiresAt] : [])) {
      const time = Date.parse(iso);
      if (Number.isFinite(time)) expiries.push(time);
    }
  }
  if (count === 0) return undefined;
  return { count, expiresAt: expiries.length > 0 ? Math.min(...expiries) : undefined };
}
