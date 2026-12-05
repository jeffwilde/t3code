/**
 * The Usage page as data: one entry per agent in a fixed order, each with at most two lines (its
 * plan allowance, then its top-up or API credit). An allowance belongs to the account, so the
 * fleet shows one line; hosts appear only where they differ in account or billing.
 */
import {
  isRegistryMistralVibeConfig,
  PROVIDER_DISPLAY_NAMES,
  type ServerProvider,
} from "@t3tools/contracts";
import { routeMeter, type LimitRoute } from "@t3tools/shared/subscriptionRoutes";
import {
  collectLimitAccounts,
  collectLimitPools,
  type LimitAccount,
  type LimitPool,
  type LimitPoolWindow,
  type LimitPresentations,
} from "@t3tools/shared/usageLimits";

import { usageForecast, type UsageForecast } from "./usageForecast.ts";
import { formatMoney as money, parseAmount, percentLeft } from "./usageNumbers.ts";

/**
 * Codex's `credits.balance` window (codexUsageLimits.ts on the server): dollars of API usage the
 * ChatGPT plan includes, spent at API rates, never reset. Its route is its own way to pay.
 */
const TOP_UP_WINDOW_ID = "codex-credits";
export const INCLUDED_USAGE_ROUTE_ID = "plan-api-usage";

/** Agents always read in this order; any other agent follows, by name. */
const AGENT_ORDER = ["claudeAgent", "codex", "grok", "mistral", "opencode", "pi"];

export type AllowanceLabel = "5-hour" | "weekly" | "monthly" | "session" | "other";

export type ApiCreditValue =
  | { readonly kind: "left"; readonly text: string }
  | { readonly kind: "included"; readonly text: string }
  | { readonly kind: "percent-left"; readonly percent: number }
  | { readonly kind: "not-set-up" }
  | { readonly kind: "not-available" };

/** One plan limit: a share left, a money amount left, or none. */
export interface AllowanceLimit {
  readonly label: AllowanceLabel;
  /** Share left, 0 to 100, unrounded; or a money amount left. */
  readonly value:
    | { readonly kind: "percent"; readonly left: number }
    | { readonly kind: "amount"; readonly text: string }
    | { readonly kind: "unlimited" };
  readonly resetsAt: number | null;
  /** Whether it lasts until it resets; null before there is enough to tell. */
  readonly forecast: UsageForecast | null;
}

/** Tokens and cost of the last seven days, from the Cost and Tokens data. */
export interface WeekUsage {
  readonly totalTokens: number;
  readonly costUsd: number;
}

export type UsageLine =
  | ({ readonly kind: "allowance" } & AllowanceLimit)
  /** "API usage included with plan" | "$191,920.13 left": no reset, no "credits". */
  | { readonly kind: "included-usage"; readonly left: string }
  /** "Free limit resets" | "2 available", each expiring on its own date. */
  | {
      readonly kind: "limit-resets";
      readonly available: number;
      readonly expiresAt: readonly number[];
    }
  | { readonly kind: "api"; readonly value: ApiCreditValue }
  /** For an agent that reports no plan limit: what it used this week, or nothing. */
  | { readonly kind: "this-week"; readonly usage: WeekUsage | null };

export interface UsageHostDifference {
  readonly host: string;
  /** What this host has that the others do not, such as "API credit · $12.40 left". */
  readonly kind: "api" | "account";
  readonly api?: ApiCreditValue;
  readonly account?: string;
}

export interface UsageAgent {
  readonly key: string;
  readonly driver: ServerProvider["driver"];
  readonly label: string;
  /** Opens the agent's page. */
  readonly agentKey: string;
  /** No host is signed in: the lines are replaced by "Not signed in" and "Sign in". */
  readonly signedOut: boolean;
  /** The agent reports a plan limit; without one it shows its week instead. */
  readonly hasLimit: boolean;
  /** Every plan limit, the tightest first: one table row each on a wide screen. */
  readonly limits: readonly AllowanceLimit[];
  /** Shown as chips only when the agent uses more than one account. */
  readonly accounts: ReadonlyArray<{ readonly key: string; readonly email: string | undefined }>;
  readonly lines: readonly UsageLine[];
  readonly differs: readonly UsageHostDifference[];
}

const byName = (left: string, right: string) =>
  left.localeCompare(right, undefined, { sensitivity: "base" });

function agentRank(driver: string): number {
  const rank = AGENT_ORDER.indexOf(driver);
  return rank === -1 ? AGENT_ORDER.length : rank;
}

function allowanceLabel(window: LimitPoolWindow): AllowanceLabel {
  const minutes = window.members[0]?.window.windowDurationMins;
  if (window.kind === "session")
    return minutes === 300 || minutes === undefined ? "5-hour" : "session";
  if (window.kind === "weekly") return "weekly";
  if (window.kind === "monthly") return "monthly";
  return "other";
}

function earliestReset(window: LimitPoolWindow): number | null {
  const times = window.members.flatMap(({ window: member }) => {
    const at = member.resetsAt === undefined ? Number.NaN : Date.parse(member.resetsAt);
    return Number.isFinite(at) ? [at] : [];
  });
  return times.length === 0 ? null : Math.min(...times);
}

const LABEL_ORDER: readonly AllowanceLabel[] = ["5-hour", "session", "weekly", "monthly", "other"];

/** Every plan limit, the tightest first: a share left before an amount, then unlimited. */
function allowanceLimits(
  windows: readonly LimitPoolWindow[],
  now: number,
  locale: string | undefined,
): AllowanceLimit[] {
  const percent = windows
    .filter((window) => window.meter === undefined)
    .map((window): AllowanceLimit => {
      const resetsAt = earliestReset(window);
      return {
        label: allowanceLabel(window),
        value: { kind: "percent", left: percentLeft(window.usedPercent) },
        resetsAt,
        forecast: usageForecast({
          usedPercent: window.usedPercent,
          resetsAt,
          windowMins: window.members[0]?.window.windowDurationMins,
          now,
        }),
      };
    })
    .sort(
      (left, right) =>
        (left.value.kind === "percent" ? left.value.left : 100) -
          (right.value.kind === "percent" ? right.value.left : 100) ||
        LABEL_ORDER.indexOf(left.label) - LABEL_ORDER.indexOf(right.label),
    );
  if (percent.length > 0) return percent;
  for (const window of windows) {
    const first = window.members[0]?.window;
    if (window.meter === "unlimited") {
      return [
        {
          label: allowanceLabel(window),
          value: { kind: "unlimited" },
          resetsAt: null,
          forecast: null,
        },
      ];
    }
    if (window.meter === "amount" && typeof first?.remainingAmount === "number") {
      return [
        {
          label: allowanceLabel(window),
          value: { kind: "amount", text: money(first.remainingAmount, first.currency, locale) },
          resetsAt: earliestReset(window),
          forecast: null,
        },
      ];
    }
  }
  return [];
}

function apiValue(route: LimitRoute, locale: string | undefined): ApiCreditValue {
  if (route.setup.state === "needs-setup") return { kind: "not-set-up" };
  if (route.setup.state !== "ready") return { kind: "not-available" };
  const meter = routeMeter(route.windows);
  switch (meter?.kind) {
    case "left":
      return { kind: "left", text: money(meter.left, meter.currency, locale) };
    case "allowance":
      return { kind: "included", text: money(meter.of, meter.currency, locale) };
    case "percent-left":
      return { kind: "percent-left", percent: meter.percent };
    case "text": {
      const amount = parseAmount(meter.text);
      return amount === undefined
        ? { kind: "not-available" }
        : { kind: "left", text: money(amount, undefined, locale) };
    }
    default:
      return { kind: "not-available" };
  }
}

const apiRoute = (accounts: readonly LimitAccount[]) =>
  accounts
    .flatMap((account) => account.routes)
    .find(
      (route) =>
        (route.kind === "included-api" || route.kind === "payg") &&
        route.id !== INCLUDED_USAGE_ROUTE_ID &&
        route.setup.state !== "unreported",
    );

function hostDifferences(
  pool: LimitPool | undefined,
  route: LimitRoute | undefined,
  locale: string | undefined,
): UsageHostDifference[] {
  const differences: UsageHostDifference[] = [];
  if (route?.hostsDiffer === true) {
    const counts = new Map<string, number>();
    for (const host of route.hosts)
      counts.set(host.setup.state, (counts.get(host.setup.state) ?? 0) + 1);
    const common = [...counts].sort((left, right) => right[1] - left[1])[0]?.[0];
    for (const host of route.hosts) {
      if (host.setup.state === common) continue;
      differences.push({
        host: host.label,
        kind: "api",
        api: apiValue({ ...route, setup: host.setup }, locale),
      });
    }
  }
  // Hosts signed in to different accounts of the same agent.
  if (pool !== undefined && pool.accounts.length > 1) {
    const main = [...pool.accounts].sort(
      (left, right) => right.environments.length - left.environments.length,
    )[0]!;
    for (const account of pool.accounts) {
      if (account === main) continue;
      for (const environment of account.environments) {
        if (main.environments.some((other) => other.environmentId === environment.environmentId))
          continue;
        differences.push({
          host: environment.label,
          kind: "account",
          account: account.email ?? account.displayName ?? account.plan ?? "",
        });
      }
    }
  }
  return differences.sort((left, right) => byName(left.host, right.host));
}

/** Every agent the selected hosts run that has usage to show or a sign-in to ask for. */
export function usageAgents(
  presentations: LimitPresentations,
  now: number,
  locale?: string,
  /** This week's tokens and cost by driver, for agents that report no plan limit. */
  week?: ReadonlyMap<string, WeekUsage>,
): readonly UsageAgent[] {
  const pools = collectLimitPools(collectLimitAccounts(presentations), now);
  // The registry's Mistral Vibe instance is the same agent as the Mistral driver, so it is
  // never a second section.
  const providers = [...presentations.values()].flatMap((presentation) =>
    (presentation.serverConfig?.providers ?? []).filter(
      (provider) =>
        provider.driver !== "acpRegistry" ||
        !isRegistryMistralVibeConfig(
          presentation.serverConfig?.settings?.providerInstances?.[provider.instanceId]?.config,
        ),
    ),
  );
  const running = providers.filter((provider) => provider.installed && provider.enabled);
  const drivers = new Set<ServerProvider["driver"]>([
    ...pools.map((pool) => pool.driver),
    // Every agent a host runs has a section, Pi included, even before it reports any usage.
    ...running.map((provider) => provider.driver),
  ]);
  const agents = [...drivers].map((driver): UsageAgent => {
    const own = running.filter((provider) => provider.driver === driver);
    const pool = pools.find((candidate) => candidate.driver === driver);
    const label =
      (driver === "acpRegistry" ? own[0]?.displayName : undefined) ??
      PROVIDER_DISPLAY_NAMES[driver] ??
      own[0]?.displayName ??
      driver;
    const signedOut =
      pool === undefined && !own.some((provider) => provider.auth.status === "authenticated");
    const accounts = pool?.accounts ?? [];
    const route = apiRoute(accounts);
    // Pool rows are keyed by kind; their members carry the provider's own window ids.
    const memberIds = (window: LimitPoolWindow) => window.members.map((member) => member.window.id);
    const planWindows = (pool?.windows ?? []).filter(
      (window) =>
        !memberIds(window).includes(TOP_UP_WINDOW_ID) &&
        (route === undefined ||
          (window.routeId !== route.id &&
            !memberIds(window).some((id) => route.windowIds.includes(id)))),
    );
    const topUpWindow = pool?.windows.find((window) =>
      memberIds(window).includes(TOP_UP_WINDOW_ID),
    );
    const topUpAmount =
      topUpWindow?.meter === "amount"
        ? (topUpWindow.remainingAmount ?? topUpWindow.members[0]?.window.remainingAmount)
        : undefined;
    const includedLeft = parseAmount(
      typeof topUpAmount === "number" ? String(topUpAmount) : topUpAmount,
    );
    const resets = accounts
      .map((account) => account.limits.resetCredits)
      .find((credits) => credits !== undefined && credits.availableCount > 0);
    const limits = allowanceLimits(planWindows, now, locale);
    const lines: UsageLine[] = [];
    if (!signedOut) {
      const tightest = limits[0];
      lines.push(
        tightest === undefined
          ? { kind: "this-week", usage: weekOf(week?.get(driver)) }
          : { kind: "allowance", ...tightest },
      );
      if (includedLeft !== undefined)
        lines.push({ kind: "included-usage", left: money(includedLeft, "USD", locale) });
      if (resets !== undefined)
        lines.push({
          kind: "limit-resets",
          available: resets.availableCount,
          expiresAt: (resets.expiresAt ?? (resets.nextExpiresAt ? [resets.nextExpiresAt] : []))
            .map((iso) => Date.parse(iso))
            .filter((time) => Number.isFinite(time)),
        });
      // An API key's credit shows only where a host has a key for it.
      const api = route === undefined ? undefined : apiValue(route, locale);
      // A key not yet set up is not shown beside the API usage the plan already includes.
      if (api !== undefined && !(api.kind === "not-set-up" && includedLeft !== undefined))
        lines.push({ kind: "api", value: api });
    }
    return {
      key: driver,
      driver,
      label,
      agentKey: own[0]?.instanceId ?? driver,
      signedOut,
      hasLimit: limits.length > 0,
      limits: signedOut ? [] : limits,
      accounts: accounts.map((account) => ({ key: account.key, email: account.email })),
      lines,
      differs: signedOut ? [] : hostDifferences(pool, route, locale),
    };
  });
  return agents.sort(
    (left, right) =>
      agentRank(left.driver) - agentRank(right.driver) || byName(left.label, right.label),
  );
}

const weekOf = (usage: WeekUsage | undefined): WeekUsage | null =>
  usage === undefined || (usage.totalTokens <= 0 && usage.costUsd <= 0) ? null : usage;

/** The agents, in order, that show their week because they report no plan limit. */
export const agentsWithoutLimit = (agents: readonly UsageAgent[]): readonly string[] =>
  agents.filter((agent) => !agent.signedOut && !agent.hasLimit).map((agent) => agent.label);

/**
 * This week's tokens and cost per agent driver, from the Cost and Tokens data's daily totals:
 * the last seven days ending `untilDay`.
 */
export function weekUsageByDriver(
  daily: ReadonlyArray<{
    readonly day: string;
    readonly byProvider: ReadonlyMap<
      string,
      { readonly costUsd: number; readonly totalTokens: number }
    >;
  }>,
  untilDay: string,
): ReadonlyMap<string, WeekUsage> {
  const until = Date.parse(`${untilDay}T00:00:00Z`);
  const since = until - 6 * 86_400_000;
  const week = new Map<string, { totalTokens: number; costUsd: number }>();
  for (const period of daily) {
    const day = Date.parse(`${period.day.slice(0, 10)}T00:00:00Z`);
    if (!Number.isFinite(day) || day < since || day > until) continue;
    for (const [kind, totals] of period.byProvider) {
      // Usage data names Claude by its CLI; the agent is the claudeAgent driver.
      const driver = kind === "claude" ? "claudeAgent" : kind;
      const sum = week.get(driver) ?? { totalTokens: 0, costUsd: 0 };
      sum.totalTokens += totals.totalTokens;
      sum.costUsd += totals.costUsd;
      week.set(driver, sum);
    }
  }
  return week;
}
