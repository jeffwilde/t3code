import type { ServerProviderUsageWindow } from "@t3tools/contracts";
import { routeCoverage, type LimitRoute } from "@t3tools/shared/subscriptionRoutes";
import type { useGT } from "gt-react-native";
import {
  formatDuration,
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
  // Codex's plan includes dollars of API usage, paid by the same sign-in (`credits.balance`).
  if (route.id === "plan-api-usage") return gt`API usage included with plan`;
  const harness = harnessRouteName(route.id, gt);
  if (harness !== undefined) return harness;
  if (isApiRoute(route)) return gt`API credit`;
  const plan = PLAN_NAME[driver];
  if (isPlanRoute(route) && plan !== undefined) return gt`${{ plan }} plan`;
  return route.label;
}

/**
 * OpenCode and Pi reach several providers, so their routes say whose plan or key it is
 * ("ChatGPT plan", "OpenAI API credit"); the model picker shows the short form, since the model
 * already says the provider.
 */
export function harnessRouteName(
  routeId: string,
  gt: Gt,
  options?: { readonly short?: boolean },
): string | undefined {
  switch (routeId) {
    case "openai-plan":
      return gt`ChatGPT plan`;
    case "anthropic-plan":
      return gt`Claude plan`;
    case "mistral-plan":
      return gt`Mistral plan`;
    case "openai-api":
      return options?.short ? gt`API credit` : gt`OpenAI API credit`;
    case "anthropic-api":
      return options?.short ? gt`API credit` : gt`Anthropic API credit`;
    case "mistral-api":
      return options?.short ? gt`API credit` : gt`Mistral API credit`;
    default:
      return undefined;
  }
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

/** "26% left this week": the Usage tab's allowance line, in the Billing row's words. */
export function allowanceLeftText(
  allowance: { readonly left: number; readonly label: string },
  gt: Gt,
): string {
  const left = formatShareLeft(allowance.left);
  if (allowance.label === "weekly") return gt`${{ left }} left this week`;
  if (allowance.label === "monthly") return gt`${{ left }} left this month`;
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
  /**
   * The plan's allowance as the Usage tab shows it (the tightest window across hosts), so both
   * screens give the same number.
   */
  readonly allowance?: {
    readonly left: number;
    readonly label: string;
    /** When the tightest window resets, epoch ms. */
    readonly resetsAt?: number | null;
  };
  /** Now, epoch ms, for "resets in 4d 14h". */
  readonly now?: number;
}

export interface RouteInventoryRow {
  /** The way to pay: "ChatGPT plan", "API credit". */
  readonly label: string;
  /** What is left on it, right-aligned: "9% left · resets in 4d 14h", "Not set up". */
  readonly value: string | undefined;
  /** Both, as one line, for screen readers and tests. */
  readonly text: string;
  readonly setUp: boolean;
}

/**
 * One row of the agent's Billing inventory: the way to pay on the left, what is left on it on the
 * right ("ChatGPT plan" | "9% left · resets in 4d 14h", "API credit" | "Not set up"). Sign-in
 * state belongs to the Sign-in card; the row only says when a way to pay cannot pay at all.
 */
export function routeInventoryRow(input: RouteInventoryInput, gt: Gt): RouteInventoryRow {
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
  if (input.allowance !== undefined && isPlanRoute(input.route)) {
    const left = gt`${{ left: formatShareLeft(input.allowance.left) }} left`;
    const resetsAt = input.allowance.resetsAt;
    return row(
      resetsAt !== null && resetsAt !== undefined && input.now !== undefined
        ? `${left} · ${gt`resets in ${{ duration: formatDuration(resetsAt - input.now) }}`}`
        : left,
    );
  }
  const left = routeLeftText(input.windows, gt);
  // A key on only some hosts is a billing fact: the rest cannot pay that way.
  const coverage =
    !isPlanRoute(input.route) && hosts > 1 && ready < hosts
      ? gt`Set up on ${{ ready }} of ${{ count: hosts }} hosts`
      : undefined;
  const value = [left, coverage].filter((part): part is string => part !== undefined).join(" · ");
  return row(value.length > 0 ? value : undefined);
}

/**
 * Agents whose subagents can run on a route of their own. OpenCode names a model per agent and
 * subagent, and a model's provider id is the way it pays. Claude Code, Codex, Mistral Vibe and Pi
 * hold one credential per session for each provider, so their subagents pay as the chat does.
 */
export const PER_AGENT_ROUTE_DRIVERS: ReadonlySet<string> = new Set(["opencode"]);

/**
 * Said under Billing only when a chat has a choice: two or more ways to pay are set up. With one,
 * there is nothing to say.
 */
export function perChatChoiceText(setUpRoutes: number, gt: Gt): string | undefined {
  return setUpRoutes >= 2
    ? gt`Each chat uses the plan or API credit. Pick it in the model picker.`
    : undefined;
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

/**
 * The instance with `routeId` as the default for new chats. The first change records what older
 * chats that named no route were spending, so they keep it (the host does the same).
 */
export function withNewChatDefault<
  T extends { readonly defaultRouteId?: string; readonly unstampedRouteId?: string },
>(instance: T, routeId: string): T {
  const { defaultRouteId: previous, ...rest } = instance;
  const kept = { ...rest, unstampedRouteId: instance.unstampedRouteId ?? previous ?? "plan" };
  return (routeId === "plan" ? kept : { ...kept, defaultRouteId: routeId }) as T;
}
