import {
  type EnvironmentId,
  INCLUDED_API_WINDOW_ID,
  type IncludedApiAllowance,
  type ModelSelection,
  type ProviderBurnRoute,
  ProviderDriverKind,
  type ProviderInstanceId,
  type ServerProvider,
  type ServerProviderUsageLimits,
  type ServerProviderUsageWindow,
  type ServerSettings,
} from "@t3tools/contracts";

/**
 * Burn routes: the ways one subscription pays for usage, such as its plan windows and the API
 * allowance bundled with it. A route is a line inside its subscription, never another account.
 */

const PLAN_ROUTE_ID = "plan";
const INCLUDED_API_ROUTE_ID = INCLUDED_API_WINDOW_ID;

type RouteKind = ProviderBurnRoute["kind"];
type RouteSetup = ProviderBurnRoute["setup"];

// Servers older than routes still told these pools apart; Mistral's Vibe pool is its plan.
const IMPLIED_ROUTE_KIND: Readonly<Record<string, RouteKind>> = {
  [PLAN_ROUTE_ID]: "plan",
  [INCLUDED_API_ROUTE_ID]: "included-api",
  vibe: "plan",
  api: "included-api",
};

const ROUTE_KIND_LABEL: Readonly<Record<RouteKind, string>> = {
  plan: "Plan",
  "included-api": "Included API",
  payg: "Pay as you go",
  "via-harness": "Through a harness",
};

const ROUTE_KIND_ORDER: Readonly<Record<RouteKind, number>> = {
  plan: 0,
  "included-api": 1,
  payg: 2,
  "via-harness": 3,
};

/** The route a window meters. Without `routeId` it is an older server's: read the fields it had. */
export function windowRouteId(
  window: Pick<ServerProviderUsageWindow, "id" | "routeId" | "spendPool">,
): string {
  return (
    window.routeId ??
    window.spendPool ??
    (window.id === INCLUDED_API_WINDOW_ID ? INCLUDED_API_ROUTE_ID : PLAN_ROUTE_ID)
  );
}

/**
 * @public
 * Routes a report declares, plus those its windows imply when it declares none of theirs. */
export function usageRoutes(
  limits: ServerProviderUsageLimits | undefined,
): readonly ProviderBurnRoute[] {
  if (!limits) return [];
  const declared = limits.routes ?? [];
  const known = new Set(declared.map((route) => route.id));
  const implied = new Map<string, ServerProviderUsageWindow[]>();
  for (const window of limits.windows) {
    const id = windowRouteId(window);
    if (known.has(id)) continue;
    implied.set(id, [...(implied.get(id) ?? []), window]);
  }
  return orderRoutes([
    ...declared,
    ...[...implied].map(([id, windows]) => impliedRoute(id, windows)),
  ]);
}

function impliedRoute(
  id: string,
  windows: readonly ServerProviderUsageWindow[],
): ProviderBurnRoute {
  // An unknown id is never taken for the plan, so nothing spends it by default.
  const kind = IMPLIED_ROUTE_KIND[id] ?? "payg";
  const only = windows.length === 1 ? windows[0] : undefined;
  return {
    id,
    kind,
    label: kind !== "plan" && only ? only.label : ROUTE_KIND_LABEL[kind],
    windowIds: windows.map((window) => window.id),
    // An older server cannot set up or apply a route, so it reports only what it meters.
    setup: { state: kind === "plan" ? "ready" : "unreported" },
    credentialScope: "per-host",
    selectable: false,
  };
}

function orderRoutes(routes: readonly ProviderBurnRoute[]): readonly ProviderBurnRoute[] {
  return routes
    .map((route, index) => ({ route, index }))
    .sort(
      (left, right) =>
        ROUTE_KIND_ORDER[left.route.kind] - ROUTE_KIND_ORDER[right.route.kind] ||
        left.index - right.index,
    )
    .map(({ route }) => route);
}

/** The route a subscription spends unless a thread or the owner picks another: its plan. */
export function planRouteId(limits: ServerProviderUsageLimits | undefined): string {
  return usageRoutes(limits).find((route) => route.kind === "plan")?.id ?? PLAN_ROUTE_ID;
}

/**
 * @public
 * The instance's default route: the owner's choice, else its plan. */
export function defaultRouteIdFor(
  instanceId: ProviderInstanceId,
  provider: ServerProvider | undefined,
  settings?: Pick<ServerSettings, "providerInstances">,
): string {
  const configured =
    settings && Object.hasOwn(settings.providerInstances, instanceId)
      ? settings.providerInstances[instanceId]?.defaultRouteId
      : undefined;
  return configured ?? planRouteId(provider?.usageLimits);
}

/** The route a selection spends: its own, else its instance's default. */
export function selectionRouteId(
  selection: Pick<ModelSelection, "instanceId" | "routeId">,
  provider: ServerProvider | undefined,
  settings?: Pick<ServerSettings, "providerInstances">,
): string {
  return selection.routeId ?? defaultRouteIdFor(selection.instanceId, provider, settings);
}

function routeOf(
  provider: ServerProvider | undefined,
  routeId: string,
): ProviderBurnRoute | undefined {
  return usageRoutes(provider?.usageLimits).find((route) => route.id === routeId);
}

/** Whether the selection's route draws on a meter that has run out. Unlimited and unreported never do. */
export function routeWindowStillExhausted(window: ServerProviderUsageWindow, now: number): boolean {
  if (window.meter === "unlimited" || window.meter === "unreported") return false;
  if ((window.usedPercent ?? 0) < 100) return false;
  if (!window.resetsAt) return true;
  const at = Date.parse(window.resetsAt);
  return !Number.isFinite(at) || at > now;
}

export interface LimitRouteHost {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly instanceId: ProviderInstanceId;
  readonly setup: RouteSetup;
  readonly selectable: boolean;
}

export interface LimitRoute extends ProviderBurnRoute {
  /** The subscription's windows that meter this route, from its freshest report. */
  readonly windows: readonly ServerProviderUsageWindow[];
  /** Each host that runs the subscription, with its own state of this route. */
  readonly hosts: readonly LimitRouteHost[];
  /** Hosts report this route differently; only then do clients show per-host detail. */
  readonly hostsDiffer: boolean;
}

export interface LimitRouteReport {
  readonly host: Omit<LimitRouteHost, "setup" | "selectable"> | null;
  readonly limits: ServerProviderUsageLimits;
}

const SETUP_RANK: Readonly<Record<RouteSetup["state"], number>> = {
  ready: 0,
  "needs-setup": 1,
  unreported: 2,
  unavailable: 3,
};

const sameSetup = (left: RouteSetup, right: RouteSetup) =>
  left.state === right.state && left.methodId === right.methodId;

/**
 * One subscription's route lines. `limits` is the report its card shows; `reports` are every
 * host's and hub's reports of the same account, which decide each host's setup state.
 */
export function limitRoutes(
  limits: ServerProviderUsageLimits,
  reports: readonly LimitRouteReport[],
): readonly LimitRoute[] {
  const perReport = reports.map((report) => ({ ...report, routes: usageRoutes(report.limits) }));
  const definitions = new Map<string, ProviderBurnRoute>();
  for (const route of usageRoutes(limits)) definitions.set(route.id, route);
  for (const report of perReport) {
    for (const route of report.routes)
      if (!definitions.has(route.id)) definitions.set(route.id, route);
  }
  return orderRoutes([...definitions.values()]).map((route): LimitRoute => {
    const hosts = perReport.flatMap(({ host, routes }) => {
      if (host === null) return [];
      const own = routes.find((candidate) => candidate.id === route.id);
      return [
        {
          ...host,
          // A host that does not report the route cannot spend it there.
          setup: own?.setup ?? { state: "unavailable" as const },
          selectable: own?.selectable ?? false,
        },
      ];
    });
    const first = hosts[0];
    const hostsDiffer =
      first !== undefined &&
      hosts.some(
        (host) => !sameSetup(host.setup, first.setup) || host.selectable !== first.selectable,
      );
    const best = [...hosts].sort(
      (left, right) => SETUP_RANK[left.setup.state] - SETUP_RANK[right.setup.state],
    )[0];
    return {
      ...route,
      setup: hostsDiffer && best ? best.setup : route.setup,
      selectable: hosts.length > 0 ? hosts.some((host) => host.selectable) : route.selectable,
      windows: limits.windows.filter((window) => windowRouteId(window) === route.id),
      hosts,
      hostsDiffer,
    };
  });
}

export type LimitRouteAction = "set-up" | "use-by-default";

/** "Set up" for a route that needs it on some host; "Use by default" for a ready route that is not. */
export function limitRouteActions(
  route: Pick<LimitRoute, "id" | "kind" | "setup" | "selectable" | "hosts">,
  defaultRouteId: string | undefined,
): readonly LimitRouteAction[] {
  const actions: LimitRouteAction[] = [];
  const needsSetup =
    (route.setup.state === "needs-setup" && route.setup.methodId !== undefined) ||
    route.hosts.some(
      (host) => host.setup.state === "needs-setup" && host.setup.methodId !== undefined,
    );
  if (needsSetup) actions.push("set-up");
  if (
    route.selectable &&
    route.setup.state === "ready" &&
    route.kind !== "via-harness" &&
    route.id !== (defaultRouteId ?? PLAN_ROUTE_ID)
  ) {
    actions.push("use-by-default");
  }
  return actions;
}

const INCLUDED_API_SOURCE_DRIVER = {
  codex: ProviderDriverKind.make("codex"),
  claude: ProviderDriverKind.make("claudeAgent"),
} as const;

/** A harness instance whose models spend a route of another provider's subscription. */
export interface RouteBinding {
  readonly instanceId: ProviderInstanceId;
  /** Absent binds every model on the instance. */
  readonly modelIds?: readonly string[];
  readonly parentDriver: ProviderDriverKind;
  readonly routeId: string;
}

/** `includedApiAllowances` entries as route bindings: each spends its source's included API route. */
export function migrateIncludedApiAllowances(
  allowances: readonly IncludedApiAllowance[] | undefined,
): readonly RouteBinding[] {
  return (allowances ?? []).map((allowance) => ({
    instanceId: allowance.providerInstanceId,
    ...(allowance.modelIds === undefined ? {} : { modelIds: allowance.modelIds }),
    parentDriver: INCLUDED_API_SOURCE_DRIVER[allowance.source],
    routeId: INCLUDED_API_ROUTE_ID,
  }));
}

export function routeBindingsFromSettings(
  settings: Pick<ServerSettings, "includedApiAllowances"> | undefined,
): readonly RouteBinding[] {
  return migrateIncludedApiAllowances(settings?.includedApiAllowances);
}

export function routeBindingFor(
  bindings: readonly RouteBinding[],
  selection: { readonly instanceId: ProviderInstanceId; readonly model: string },
): RouteBinding | undefined {
  return bindings.find(
    (binding) =>
      binding.instanceId === selection.instanceId &&
      (binding.modelIds === undefined || binding.modelIds.includes(selection.model)),
  );
}

/** The first subscription of the binding's driver that reports the bound route's window. */
export function boundRouteWindow(
  providers: readonly ServerProvider[],
  binding: RouteBinding,
): { readonly provider: ServerProvider; readonly window: ServerProviderUsageWindow } | undefined {
  for (const provider of providers) {
    if (provider.driver !== binding.parentDriver) continue;
    const window = provider.usageLimits?.windows.find(
      (candidate) => windowRouteId(candidate) === binding.routeId,
    );
    if (window) return { provider, window };
  }
  return undefined;
}

const AUTOMATIC_ROUTE_KINDS: ReadonlySet<RouteKind> = new Set(["plan", "included-api"]);

/**
 * Another route of the same subscription a new thread can spend when its own route is exhausted.
 * Only routes the host can apply and has set up qualify, and never pay-as-you-go or a harness.
 */
export function alternateRouteSelection(
  provider: ServerProvider | undefined,
  selection: ModelSelection,
  currentRouteId: string,
  exhausted: (candidate: ModelSelection) => boolean,
): ModelSelection | undefined {
  // Only a host that applies `routeId` at session start can be asked for another route.
  if (provider?.burnRoutes !== true) return undefined;
  for (const route of usageRoutes(provider.usageLimits)) {
    if (
      route.id === currentRouteId ||
      !route.selectable ||
      route.setup.state !== "ready" ||
      !AUTOMATIC_ROUTE_KINDS.has(route.kind) ||
      (route.models !== undefined && !route.models.includes(selection.model))
    ) {
      continue;
    }
    const candidate = { ...selection, routeId: route.id };
    if (!exhausted(candidate)) return candidate;
  }
  return undefined;
}

const SPENDS_PLAN = (route: ProviderBurnRoute | undefined) => route?.kind === "plan";

/**
 * The selection an agent's new thread runs on. On its parent's instance it inherits the parent's
 * route; it may name a route beyond the plan only when the parent spends that same route.
 */
export function agentLaunchSelection(input: {
  readonly parent: Pick<ModelSelection, "instanceId" | "routeId"> | null;
  readonly requested: ModelSelection;
  readonly provider: ServerProvider | undefined;
  readonly settings?: Pick<ServerSettings, "providerInstances">;
}): ModelSelection {
  const { parent, requested, provider, settings } = input;
  const sameInstance = parent !== null && parent.instanceId === requested.instanceId;
  const inherited = sameInstance ? parent.routeId : undefined;
  const { routeId: asked, ...withoutRoute } = requested;
  if (asked === undefined) {
    return inherited === undefined ? requested : { ...withoutRoute, routeId: inherited };
  }
  const parentRoute = sameInstance ? selectionRouteId(parent, provider, settings) : undefined;
  if (SPENDS_PLAN(routeOf(provider, asked)) || parentRoute === asked) return requested;
  return inherited === undefined ? withoutRoute : { ...withoutRoute, routeId: inherited };
}

/** What one route line says about its meter, before a client words it. */
export type RouteMeter =
  | {
      readonly kind: "left";
      readonly left: number;
      readonly of?: number;
      readonly currency?: string;
    }
  | { readonly kind: "percent-left"; readonly percent: number }
  | { readonly kind: "text"; readonly text: string }
  | { readonly kind: "allowance"; readonly of: number; readonly currency?: string }
  | { readonly kind: "unlimited" };

/** The first window of a route that says how much is left, as plain facts. */
export function routeMeter(windows: readonly ServerProviderUsageWindow[]): RouteMeter | undefined {
  for (const window of windows) {
    const currency = window.currency ? { currency: window.currency } : {};
    if (window.meter === "unlimited") return { kind: "unlimited" };
    if (window.meter === "amount" && typeof window.remainingAmount === "number")
      return {
        kind: "left",
        left: window.remainingAmount,
        ...(window.allowanceAmount === undefined ? {} : { of: window.allowanceAmount }),
        ...currency,
      };
    if (window.meter === "amount" && typeof window.remainingAmount === "string")
      return { kind: "text", text: window.remainingAmount };
    if (window.meter === "unreported" && window.allowanceAmount !== undefined)
      return { kind: "allowance", of: window.allowanceAmount, ...currency };
    if (window.meter === undefined)
      return { kind: "percent-left", percent: Math.max(0, 100 - Math.round(window.usedPercent)) };
  }
  return undefined;
}

/** The sign-in method that sets a route's key up, also when it is ready (to change the key). */
export function routeKeyMethodId(
  driver: ProviderDriverKind,
  route: Pick<ProviderBurnRoute, "kind" | "setup"> & { readonly id?: string },
): string | undefined {
  if (route.setup.methodId !== undefined) return route.setup.methodId;
  // Codex's included API usage comes with the ChatGPT plan: there is no key to set or change.
  if (route.id === "plan-api-usage") return undefined;
  if (route.kind !== "included-api") return undefined;
  if (driver === "codex" || driver === "claudeAgent") return "included-api-key";
  if (driver === "mistral") return "studio-api-key";
  return undefined;
}

/** The route an agent spends by default: the owner's choice, else its plan. */
export function providerDefaultRouteId(provider: ServerProvider | undefined): string {
  return provider?.defaultRouteId ?? planRouteId(provider?.usageLimits);
}

/** Which hosts can pay through a route; "Pay with this" waits until every host can. */
export function routeCoverage(route: Pick<LimitRoute, "setup" | "selectable" | "hosts">): {
  readonly ready: readonly string[];
  readonly missing: readonly string[];
  /** Ready everywhere it is reported, so choosing it never strands a host. */
  readonly everywhere: boolean;
} {
  const ready = route.hosts.filter((host) => host.setup.state === "ready").map((host) => host.label);
  const missing = route.hosts
    .filter((host) => host.setup.state !== "ready")
    .map((host) => host.label);
  return {
    ready,
    missing,
    everywhere:
      route.setup.state === "ready" && (route.hosts.length === 0 || missing.length === 0),
  };
}
