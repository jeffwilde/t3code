import type { ServerProviderUsageWindow } from "@t3tools/contracts";
import { routeCoverage, type LimitRoute } from "@t3tools/shared/subscriptionRoutes";
import type { useGT } from "gt-react-native";
import {
  formatMoney,
  formatPercentLeft as formatShareLeft,
  percentLeft,
} from "../usage/usageNumbers";

type Gt = ReturnType<typeof useGT>;

const PLAN_ROUTES: ReadonlySet<string> = new Set(["plan", "vibe"]);
const API_ROUTES: ReadonlySet<string> = new Set(["api", "included-api", "payg"]);

/** The plan each provider's allowance comes with. */
const PLAN_NAME: Readonly<Record<string, string>> = {
  claudeAgent: "Claude",
  codex: "ChatGPT",
  mistral: "Mistral Vibe",
};

interface RouteWords {
  readonly id: string;
  readonly label: string;
  readonly kind?: string;
}

const isPlanRoute = (route: RouteWords) => route.kind === "plan" || PLAN_ROUTES.has(route.id);
const isApiRoute = (route: RouteWords) =>
  route.kind === "included-api" || route.kind === "payg" || API_ROUTES.has(route.id);

/**
 * What a way to pay is, in the two words every provider shares: its plan, or API credit. The same
 * words name the route in the model picker ("GPT-6.2 · API credit"). Anything else keeps the
 * host's own name for it.
 */
export function routeName(driver: string, route: RouteWords, gt: Gt): string {
  if (isApiRoute(route)) return gt`API credit`;
  const plan = PLAN_NAME[driver];
  if (isPlanRoute(route) && plan !== undefined) return gt`${{ plan }} plan`;
  return route.label;
}

/** "$412.50"; another currency keeps its own sign. */
export const formatDollars = (amount: number, currency?: string): string =>
  formatMoney(amount, currency);

/** "31%" left of a window that reports the share used. */
export const formatPercentLeft = (usedPercent: number): string =>
  formatShareLeft(percentLeft(usedPercent));

const PERCENT_ORDER: Readonly<Record<ServerProviderUsageWindow["kind"], number>> = {
  weekly: 0,
  monthly: 1,
  session: 2,
  other: 3,
};

/**
 * What is left on a route, from its windows: money first, then the weekly allowance, then any
 * other percent. Undefined when the route reports nothing readable.
 */
export function routeLeftText(
  windows: ReadonlyArray<ServerProviderUsageWindow>,
  gt: Gt,
): string | undefined {
  for (const window of windows) {
    if (window.meter === "amount" && typeof window.remainingAmount === "number")
      return gt`${{ left: formatDollars(window.remainingAmount, window.currency) }} left`;
  }
  for (const window of windows) {
    if (window.meter === "unreported" && window.allowanceAmount !== undefined)
      return gt`${{ total: formatDollars(window.allowanceAmount, window.currency) }} a month included`;
    if (window.meter === "unlimited") return gt`Unlimited`;
  }
  const percent = [...windows]
    .filter((window) => window.meter === undefined)
    .sort((left, right) => PERCENT_ORDER[left.kind] - PERCENT_ORDER[right.kind])[0];
  if (percent === undefined) return undefined;
  const left = formatPercentLeft(percent.usedPercent);
  if (percent.kind === "weekly") return gt`${{ left }} left this week`;
  if (percent.kind === "monthly") return gt`${{ left }} left this month`;
  return gt`${{ left }} left`;
}

/** What the inventory row of one route needs: its words, and whether it offers "Set up". */
export interface RouteInventoryInput {
  readonly driver: string;
  readonly route: RouteWords;
  /** Hosts that report the route, and how many of them can pay with it now. */
  readonly hosts: number;
  readonly ready: number;
  /** The route asks for a key or sign-in before it can pay. */
  readonly needsSetup: boolean;
  readonly windows: ReadonlyArray<ServerProviderUsageWindow>;
}

export interface RouteInventoryRow {
  readonly text: string;
  readonly setUp: boolean;
}

/**
 * One line of the agent's Billing inventory, such as "ChatGPT plan · Signed in on all 4 hosts ·
 * 31% left this week" or "API credit · Not set up". It describes the route; it never switches it.
 */
export function routeInventoryRow(input: RouteInventoryInput, gt: Gt): RouteInventoryRow {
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
                gt`${{ total: formatDollars(included.allowanceAmount, included.currency) }} a month included`,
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

/** Said on every agent page: no harness picks a route per tool call or subagent yet. */
export function oneRoutePerChatText(agent: string, gt: Gt): string {
  return gt`${{ agent }} uses one route per chat`;
}

/**
 * The routes a new chat can default to: ones the agent applies per chat and that can pay on at
 * least one host. A harness route (another agent paying) is chosen in the model picker instead.
 */
export function defaultRouteChoices<
  Route extends Pick<LimitRoute, "kind" | "selectable" | "setup" | "hosts">,
>(routes: ReadonlyArray<Route>): ReadonlyArray<Route> {
  return routes.filter(
    (route) =>
      route.selectable && route.kind !== "via-harness" && routeCoverage(route).ready.length > 0,
  );
}
