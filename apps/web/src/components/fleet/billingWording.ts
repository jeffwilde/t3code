import { formatMoney, formatPercentLeft, percentLeft } from "@t3tools/client-runtime/usage";
import type { ServerProviderUsageWindow } from "@t3tools/contracts";
import type { useGT } from "gt-react";

/**
 * The agent page's Billing inventory, in the phone's words: one line per way to pay, such as
 * "ChatGPT plan · Signed in on all 4 hosts · 31% left this week" or "API credit · Not set up".
 * It describes each route; it never switches one.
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
  readonly text: string;
  readonly setUp: boolean;
}

export function routeInventoryRow(
  input: {
    readonly driver: string;
    readonly route: RouteWords;
    readonly hosts: number;
    readonly ready: number;
    readonly needsSetup: boolean;
    readonly windows: ReadonlyArray<ServerProviderUsageWindow>;
  },
  gt: Gt,
): RouteInventoryRow {
  const name = routeName(input.driver, input.route, gt);
  const { hosts, ready } = input;
  if (ready === 0) {
    if (input.needsSetup || isApiRoute(input.route)) {
      const included = input.windows.find(
        (window) => window.meter === "unreported" && window.allowanceAmount !== undefined,
      );
      return {
        text: [
          name,
          gt`Not set up`,
          ...(included?.allowanceAmount === undefined
            ? []
            : [
                gt`${{ total: formatMoney(included.allowanceAmount, included.currency) }} a month included`,
              ]),
        ].join(" · "),
        setUp: true,
      };
    }
    return { text: [name, gt`Not signed in`].join(" · "), setUp: false };
  }
  const coverage = isPlanRoute(input.route)
    ? hosts <= 1
      ? gt`Signed in`
      : ready === hosts
        ? gt`Signed in on all ${{ count: hosts }} hosts`
        : gt`Signed in on ${{ ready }} of ${{ count: hosts }} hosts`
    : hosts > 1 && ready < hosts
      ? gt`Set up on ${{ ready }} of ${{ count: hosts }} hosts`
      : undefined;
  const left = routeLeftText(input.windows, gt);
  return {
    text: [name, coverage, left].filter((part): part is string => part !== undefined).join(" · "),
    setUp: false,
  };
}
