import {
  type CredentialScope,
  INCLUDED_API_WINDOW_ID,
  type ProviderBurnRoute,
  type ProviderUsageLimitsUpdate,
  type ServerProviderResetCredits,
  type ServerProviderUsageLimits,
  type ServerProviderUsageWindow,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import type * as CodexErrors from "effect-codex-app-server/errors";

import { clampPercent, makeUsageLimits } from "@t3tools/provider-core/server/usageLimits";

interface CodexRateLimitWindow {
  readonly usedPercent: number;
  readonly resetsAt?: number | null;
  readonly windowDurationMins?: number | null;
}

/** App-server camelCase or wham/usage snake_case. Balance is shown only when present. */
export interface CodexCreditsSnapshot {
  readonly balance?: string | number | null;
  readonly hasCredits?: boolean;
  readonly has_credits?: boolean;
  readonly unlimited?: boolean;
}

export interface CodexIndividualLimitSnapshot {
  readonly remainingPercent?: number;
  readonly remaining_percent?: number;
  readonly resetsAt?: number | null;
  readonly reset_at?: number | null;
  /** Reported remaining balance. Not computed from limit and used. */
  readonly remaining?: string | number | null;
}

export interface CodexRateLimitSnapshot {
  readonly limitId?: string | null;
  readonly planType?: string | null;
  readonly rateLimitReachedType?: string | null;
  readonly primary?: CodexRateLimitWindow | null;
  readonly secondary?: CodexRateLimitWindow | null;
  readonly individualLimit?: CodexIndividualLimitSnapshot | null;
  readonly credits?: CodexCreditsSnapshot | null;
}

export interface CodexResetCreditsSummary {
  readonly availableCount: number;
  readonly credits?: ReadonlyArray<{
    readonly status: string;
    readonly expiresAt?: number | null;
  }> | null;
}

const PLAN_ROUTE_ID = "plan";

/** What the instance knows about one route; a hub account leaves it out. */
export interface CodexRouteState {
  readonly setup: ProviderBurnRoute["setup"];
  readonly selectable: boolean;
  readonly credentialScope: CredentialScope;
}

export interface CodexRouteStates {
  readonly plan?: CodexRouteState;
  readonly includedApi?: CodexRouteState;
}

const SESSION_MINS = 5 * 60;
const WEEK_MINS = 7 * 24 * 60;
const MONTH_MINS = 30 * 24 * 60;

function isoFromEpochSeconds(value: number | null | undefined): string | undefined {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) return undefined;
  const dt = DateTime.make(value * 1000);
  return Option.isSome(dt) ? DateTime.formatIso(dt.value) : undefined;
}

function kindForDuration(mins: number): ServerProviderUsageWindow["kind"] {
  if (mins >= MONTH_MINS) return "monthly";
  if (mins >= WEEK_MINS) return "weekly";
  return "session";
}

function labelForKind(kind: ServerProviderUsageWindow["kind"]): string {
  return kind === "session" ? "Session" : kind === "weekly" ? "Weekly" : "Monthly";
}

/** The provider's own remaining figure. Empty and non-finite values are absent, not zero. */
function reportedAmount(value: string | number | null | undefined): string | undefined {
  if (typeof value === "number") {
    return Number.isFinite(value) ? String(value) : undefined;
  }
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

/**
 * `credits.balance`: dollars of API usage the ChatGPT plan includes, spent at standard API rates
 * and never reset (the account owner's statement; the app-server names no unit). It is its own
 * way to pay, beside the plan's weekly limit.
 */
export const CODEX_CREDITS_WINDOW_ID = "codex-credits";
export const CODEX_INCLUDED_USAGE_ROUTE_ID = "plan-api-usage";

function codexCreditsWindow(
  credits: CodexCreditsSnapshot | null | undefined,
): ServerProviderUsageWindow | undefined {
  if (!credits) return undefined;
  // A balance with no reset: it never reads as used up and carries no reset time.
  const base = {
    id: CODEX_CREDITS_WINDOW_ID,
    routeId: CODEX_INCLUDED_USAGE_ROUTE_ID,
    kind: "other" as const,
    label: "API usage included with plan",
    usedPercent: 0,
  };
  if (credits.unlimited === true) return { ...base, meter: "unlimited" };
  const balance = reportedAmount(credits.balance);
  if (balance === undefined) return undefined;
  const dollars = Number(balance);
  return Number.isFinite(dollars)
    ? { ...base, meter: "amount", remainingAmount: dollars, currency: "USD" }
    : { ...base, meter: "amount", remainingAmount: balance };
}

/** primary/secondary are positions; without windowDurationMins, paid plans use 5-hour/weekly windows and Free/Go use monthly. */
function codexRateLimitsToWindows(
  snapshot: CodexRateLimitSnapshot,
): ReadonlyArray<ServerProviderUsageWindow> {
  // Keep model-specific limits out of main allowance rows; older CLIs omit limit IDs.
  if (snapshot.limitId && snapshot.limitId !== "codex") return [];
  const isMonthlyPlan = snapshot.planType === "free" || snapshot.planType === "go";
  const positions = [
    ["primary", snapshot.primary, isMonthlyPlan ? MONTH_MINS : SESSION_MINS],
    ["secondary", snapshot.secondary, WEEK_MINS],
  ] as const;
  const windows: ServerProviderUsageWindow[] = [];
  for (const [id, window, fallbackMins] of positions) {
    if (!window || !Number.isFinite(window.usedPercent)) continue;
    const windowDurationMins =
      typeof window.windowDurationMins === "number" ? window.windowDurationMins : fallbackMins;
    const kind = kindForDuration(windowDurationMins);
    const resetsAt = isoFromEpochSeconds(window.resetsAt);
    windows.push({
      id,
      routeId: PLAN_ROUTE_ID,
      kind,
      label: labelForKind(kind),
      usedPercent: clampPercent(window.usedPercent),
      windowDurationMins,
      ...(resetsAt ? { resetsAt } : {}),
    });
  }
  const individualLimit = snapshot.individualLimit;
  const remainingPercent = individualLimit?.remainingPercent ?? individualLimit?.remaining_percent;
  if (
    individualLimit &&
    typeof remainingPercent === "number" &&
    Number.isFinite(remainingPercent)
  ) {
    const resetsAt = isoFromEpochSeconds(individualLimit.resetsAt ?? individualLimit.reset_at);
    const remaining = reportedAmount(individualLimit.remaining);
    windows.push({
      id: "individual",
      // The credit cap is spent past the plan windows, by the plan itself.
      routeId: PLAN_ROUTE_ID,
      kind: "monthly",
      label: "Monthly credit limit",
      usedPercent: clampPercent(100 - remainingPercent),
      ...(remaining ? { remainingAmount: remaining } : {}),
      ...(resetsAt ? { resetsAt } : {}),
    });
  }
  const credits = codexCreditsWindow(snapshot.credits);
  if (credits) windows.push(credits);
  return windows;
}

function codexResetCreditsToContract(
  summary: CodexResetCreditsSummary | null | undefined,
): ServerProviderResetCredits | undefined {
  if (!summary) return undefined;
  const expiries = (summary.credits ?? [])
    .filter((credit) => credit.status === "available")
    .map((credit) => credit.expiresAt)
    .filter((value): value is number => typeof value === "number");
  const nextExpiresAt =
    expiries.length > 0 ? isoFromEpochSeconds(Math.min(...expiries)) : undefined;
  const expiresAt = [...expiries]
    .sort((left, right) => left - right)
    .flatMap((value) => isoFromEpochSeconds(value) ?? []);
  return {
    availableCount: Math.max(0, summary.availableCount),
    ...(nextExpiresAt ? { nextExpiresAt } : {}),
    ...(expiresAt.length > 0 ? { expiresAt } : {}),
  };
}

/**
 * The plan and, when the plan bundles API credit or the instance has an API key for it, the API
 * credit route. Without the instance's own states nothing is selectable.
 */
function codexBurnRoutes(
  windows: ReadonlyArray<ServerProviderUsageWindow>,
  states?: CodexRouteStates,
): ReadonlyArray<ProviderBurnRoute> {
  const planWindowIds = windows
    .filter((window) => window.routeId === PLAN_ROUTE_ID)
    .map((window) => window.id);
  const included = windows.filter((window) => window.routeId === INCLUDED_API_WINDOW_ID);
  const routes: ProviderBurnRoute[] = [];
  if (planWindowIds.length > 0 || states?.plan) {
    routes.push({
      id: PLAN_ROUTE_ID,
      kind: "plan",
      label: "Plan",
      windowIds: planWindowIds,
      setup: states?.plan?.setup ?? { state: "ready" },
      credentialScope: states?.plan?.credentialScope ?? "per-host",
      selectable: states?.plan?.selectable ?? false,
    });
  }
  const includedUsage = windows.filter((window) => window.routeId === CODEX_INCLUDED_USAGE_ROUTE_ID);
  if (includedUsage.length > 0) {
    const left = includedUsage[0]!;
    const ready =
      left.meter === "unlimited" ||
      (typeof left.remainingAmount === "number" ? left.remainingAmount > 0 : true);
    routes.push({
      id: CODEX_INCLUDED_USAGE_ROUTE_ID,
      kind: "included-api",
      label: "API usage included with plan",
      windowIds: includedUsage.map((window) => window.id),
      // The same ChatGPT sign-in pays it: Codex spends it once the weekly limit is used.
      setup: { state: ready ? "ready" : "unreported" },
      credentialScope: states?.plan?.credentialScope ?? "per-host",
      selectable: false,
    });
  }
  if (states?.includedApi) {
    routes.push({
      id: INCLUDED_API_WINDOW_ID,
      kind: "included-api",
      label: "API credits",
      windowIds: included.map((window) => window.id),
      setup: states?.includedApi?.setup ?? { state: "unreported" },
      credentialScope: states?.includedApi?.credentialScope ?? "fleet-replicable",
      selectable: states?.includedApi?.selectable ?? false,
    });
  }
  return routes;
}

export function codexRateLimitsToLimits(input: {
  readonly snapshot: CodexRateLimitSnapshot;
  readonly rateLimitsByLimitId?:
    | Readonly<Record<string, CodexRateLimitSnapshot>>
    | null
    | undefined;
  readonly resetCredits?: CodexResetCreditsSummary | null | undefined;
  readonly checkedAt: string;
  readonly routes?: CodexRouteStates;
  /** The API credit line, read with the route's admin key (`includedApiWindow`). */
  readonly includedApi?: ServerProviderUsageWindow | undefined;
}): ServerProviderUsageLimits {
  const resetCredits = codexResetCreditsToContract(input.resetCredits);
  const selected = input.rateLimitsByLimitId?.codex ?? input.snapshot;
  const snapshot =
    selected.credits === undefined &&
    input.snapshot.credits !== undefined &&
    selected !== input.snapshot
      ? { ...selected, credits: input.snapshot.credits }
      : selected;
  const windows = [
    ...codexRateLimitsToWindows(snapshot),
    ...(input.includedApi ? [input.includedApi] : []),
  ];
  const routes = codexBurnRoutes(windows, input.routes);
  return {
    ...makeUsageLimits({
      checkedAt: input.checkedAt,
      windows,
    }),
    ...(routes.length > 0 ? { routes } : {}),
    ...(resetCredits ? { resetCredits } : {}),
  };
}

export function codexRateLimitsToUpdate(
  snapshot: CodexRateLimitSnapshot,
  previous?: CodexRateLimitSnapshot,
): ProviderUsageLimitsUpdate | undefined {
  const previousWindows = previous ? codexRateLimitsToWindows(previous) : [];
  // Token ticks repeat session-cached limits that may predate an account probe or reset.
  const windows = codexRateLimitsToWindows(snapshot).filter((window) => {
    const existing = previousWindows.find((candidate) => candidate.id === window.id);
    return (
      !existing ||
      existing.kind !== window.kind ||
      existing.usedPercent !== window.usedPercent ||
      existing.resetsAt !== window.resetsAt ||
      existing.windowDurationMins !== window.windowDurationMins ||
      existing.remainingAmount !== window.remainingAmount ||
      existing.meter !== window.meter
    );
  });
  return windows.length > 0 ? { windows } : undefined;
}

export function codexRateLimitsFailureMessage(error: CodexErrors.CodexAppServerError): string {
  switch (error._tag) {
    case "CodexAppServerRequestError":
      return `Codex could not read usage (JSON-RPC ${error.code}).`;
    case "CodexAppServerSpawnError":
      return "Codex could not be started to read usage.";
    case "CodexAppServerProcessExitedError":
      return "Codex exited before it could report usage.";
    default:
      return "Codex did not answer the usage request.";
  }
}

/** Rate-limit notifications are partial: omitted fields preserve earlier session values. */
export function mergeCodexRateLimits(
  previous: CodexRateLimitSnapshot | undefined,
  update: CodexRateLimitSnapshot,
): CodexRateLimitSnapshot | undefined {
  // Model-specific snapshots must not overwrite the main allowance.
  if (update.limitId && update.limitId !== "codex") return previous;
  if (!previous) return update;
  return {
    ...previous,
    ...(update.limitId !== undefined ? { limitId: update.limitId } : {}),
    ...(update.planType !== undefined ? { planType: update.planType } : {}),
    ...(update.rateLimitReachedType !== undefined
      ? { rateLimitReachedType: update.rateLimitReachedType }
      : {}),
    ...(update.primary !== undefined ? { primary: update.primary } : {}),
    ...(update.secondary !== undefined ? { secondary: update.secondary } : {}),
    ...(update.individualLimit !== undefined ? { individualLimit: update.individualLimit } : {}),
    ...(update.credits !== undefined ? { credits: update.credits } : {}),
  };
}

/** All exhausted windows must reset before a continuation can run. */
export function codexUsageLimitResetAt(
  snapshot: CodexRateLimitSnapshot | undefined,
): string | null {
  if (!snapshot) return null;
  const windows = codexRateLimitsToWindows(snapshot).filter(
    (window) => window.usedPercent >= 100 && window.id !== INCLUDED_API_WINDOW_ID,
  );
  if (windows.length === 0 || windows.some((window) => !window.resetsAt)) return null;
  return windows.reduce<string | null>(
    (latest, window) =>
      latest === null || Date.parse(window.resetsAt!) > Date.parse(latest)
        ? window.resetsAt!
        : latest,
    null,
  );
}

const CODEX_RESET_TEXT =
  /[Tt]ry again at (?:([A-Z][a-z]{2}) (\d{1,2})(?:st|nd|rd|th), (\d{4}) )?(\d{1,2}):(\d{2}) ([AP]M)\./;
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** The zone Codex prints reset times in: its own `TZ`, else the server's. */
export function codexTimeZone(
  environment: Readonly<Record<string, string | undefined>>,
): DateTime.TimeZone {
  return Option.getOrElse(
    DateTime.zoneMakeNamed(environment.TZ?.replace(/^:/, "") ?? ""),
    DateTime.zoneMakeLocal,
  );
}

/**
 * Codex writes a usage limit's reset into its error text in its own local time:
 * "Try again at 3:37 PM." for today, else "try again at Nov 11th, 2026 3:37 PM.".
 * It is the only reset left when a proxy such as CLIProxyAPI strips the rate-limit snapshot.
 * `failedAt` is when Codex reported the failure, which fixes the date of today's form.
 */
export function codexMessageResetAt(
  message: string,
  failedAt: DateTime.DateTime,
  zone: DateTime.TimeZone,
): string | null {
  const match = CODEX_RESET_TEXT.exec(message);
  if (!match) return null;
  const [, month, day, year, hour, minute, meridiem] = match;
  const monthIndex = month === undefined ? undefined : MONTHS.indexOf(month);
  if (monthIndex === -1) return null;
  const today = DateTime.toParts(DateTime.setZone(failedAt, zone));
  const reset = DateTime.makeZoned(
    {
      year: monthIndex === undefined ? today.year : Number(year),
      month: monthIndex === undefined ? today.month : monthIndex + 1,
      day: monthIndex === undefined ? today.day : Number(day),
      hour: (Number(hour) % 12) + (meridiem === "PM" ? 12 : 0),
      minute: Number(minute),
    },
    // The repeated hour at a DST fall-back takes its later instant so a resume never fires early.
    { timeZone: zone, adjustForTimeZone: true, disambiguation: "later" },
  );
  if (Option.isNone(reset)) return null;
  // Codex drops the seconds, so the next minute is the first one past the reset.
  const resetAt = DateTime.add(reset.value, { minutes: 1 });
  return DateTime.isGreaterThan(resetAt, failedAt) ? DateTime.formatIso(resetAt) : null;
}
