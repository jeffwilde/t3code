import {
  formatDuration,
  formatMoney,
  formatPercentLeft,
  percentLeft,
} from "@t3tools/client-runtime/usage";
import type { ServerProviderUsageWindow } from "@t3tools/contracts";
import type { useGT } from "gt-react";

/**
 * The agent page's Billing inventory, in the phone's words: one row per way to pay, such as
 * "ChatGPT plan" | "9% left · resets in 4d 14h" or "API credit" | "Not set up". It describes
 * each route; it never switches one.
 */
type Gt = ReturnType<typeof useGT>;

const PLAN_ROUTES: ReadonlySet<string> = new Set(["plan", "vibe"]);
const API_ROUTES: ReadonlySet<string> = new Set(["api", "included-api", "payg"]);
const PLAN_NAME: Readonly<Record<string, string>> = {
  claudeAgent: "Claude",
  codex: "ChatGPT",
  mistral: "Mistral Vibe",
};

export interface RouteWords {
  readonly id: string;
  readonly label: string;
  readonly kind?: string;
}

const isPlanRoute = (route: RouteWords) => route.kind === "plan" || PLAN_ROUTES.has(route.id);
const isApiRoute = (route: RouteWords) =>
  route.kind === "included-api" || route.kind === "payg" || API_ROUTES.has(route.id);

export function routeName(driver: string, route: RouteWords, gt: Gt): string {
  // Codex's plan includes dollars of API usage, paid by the same sign-in (`credits.balance`).
  if (route.id === "plan-api-usage") return gt`API usage included with plan`;
  if (isApiRoute(route)) return gt`API credit`;
  const plan = PLAN_NAME[driver];
  if (isPlanRoute(route) && plan !== undefined) return gt`${{ plan }} plan`;
  return route.label;
}

const PERCENT_ORDER: Readonly<Record<ServerProviderUsageWindow["kind"], number>> = {
  weekly: 0,
  monthly: 1,
  session: 2,
  other: 3,
};

function routeLeftText(
  windows: ReadonlyArray<ServerProviderUsageWindow>,
  gt: Gt,
): string | undefined {
  for (const window of windows) {
    if (window.meter === "amount" && typeof window.remainingAmount === "number")
      return gt`${{ left: formatMoney(window.remainingAmount, window.currency) }} left`;
  }
  for (const window of windows) {
    if (window.meter === "unreported" && window.allowanceAmount !== undefined)
      return gt`${{ total: formatMoney(window.allowanceAmount, window.currency) }} a month included`;
    if (window.meter === "unlimited") return gt`Unlimited`;
  }
  const percent = [...windows]
    .filter((window) => window.meter === undefined)
    .sort((left, right) => PERCENT_ORDER[left.kind] - PERCENT_ORDER[right.kind])[0];
  if (percent === undefined) return undefined;
  const left = formatPercentLeft(percentLeft(percent.usedPercent));
  if (percent.kind === "weekly") return gt`${{ left }} left this week`;
  if (percent.kind === "monthly") return gt`${{ left }} left this month`;
  return gt`${{ left }} left`;
}

export interface RouteInventoryRow {
  /** The way to pay: "ChatGPT plan", "API credit". */
  readonly label: string;
  /** What is left on it, right-aligned: "9% left · resets in 4d 14h", "Not set up". */
  readonly value: string | undefined;
  readonly text: string;
  readonly setUp: boolean;
}

/**
 * One row of the agent's Billing inventory: the way to pay on the left, what is left on it on the
 * right. Sign-in state belongs to the Sign-in card; a row only says when it cannot pay at all.
 */
export function routeInventoryRow(
  input: {
    readonly driver: string;
    readonly route: RouteWords;
    readonly hosts: number;
    readonly ready: number;
    readonly needsSetup: boolean;
    readonly windows: ReadonlyArray<ServerProviderUsageWindow>;
    /** Now, epoch ms, for "resets in 4d 14h". */
    readonly now: number;
  },
  gt: Gt,
): RouteInventoryRow {
  const label = routeName(input.driver, input.route, gt);
  const row = (value: string | undefined, setUp = false): RouteInventoryRow => ({
    label,
    value,
    text: value === undefined ? label : `${label} · ${value}`,
    setUp,
  });
  const { hosts, ready } = input;
  if (ready === 0) {
    // Nothing more is known about a way to pay that is not set up.
    if (input.needsSetup || isApiRoute(input.route)) return row(gt`Not set up`, true);
    return row(gt`Not signed in`);
  }
  if (isPlanRoute(input.route)) {
    // The window that runs out first, and when it resets.
    const tightest = input.windows
      .filter((window) => window.meter === undefined)
      .sort((left, right) => right.usedPercent - left.usedPercent)[0];
    if (tightest !== undefined) {
      const left = gt`${{ left: formatPercentLeft(percentLeft(tightest.usedPercent)) }} left`;
      const resetsAt = tightest.resetsAt === undefined ? Number.NaN : Date.parse(tightest.resetsAt);
      return row(
        Number.isFinite(resetsAt)
          ? `${left} · ${gt`resets in ${{ duration: formatDuration(resetsAt - input.now) }}`}`
          : left,
      );
    }
  }
  const left = routeLeftText(input.windows, gt);
  const coverage =
    !isPlanRoute(input.route) && hosts > 1 && ready < hosts
      ? gt`Set up on ${{ ready }} of ${{ count: hosts }} hosts`
      : undefined;
  const value = [left, coverage].filter((part): part is string => part !== undefined).join(" · ");
  return row(value.length > 0 ? value : undefined);
}
