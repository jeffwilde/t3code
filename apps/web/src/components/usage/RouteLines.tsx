import { routeMeter, type LimitRoute, type RouteMeter } from "@t3tools/shared/subscriptionRoutes";
import { useGT } from "gt-react";

import { Button } from "../ui/button";

/** One way a subscription pays for usage, as `limitRoutes` reports it. */
export type RouteLine = LimitRoute;

export type RouteLineAction = "set-up" | "use-by-default";

type Gt = ReturnType<typeof useGT>;

const money = (amount: number, currency: string | undefined) =>
  new Intl.NumberFormat(undefined, {
    style: "currency",
    currency: currency ?? "USD",
    maximumFractionDigits: amount % 1 === 0 ? 0 : 2,
  }).format(amount);

function meterText(meter: RouteMeter | undefined, gt: Gt): string | undefined {
  if (meter === undefined) return undefined;
  switch (meter.kind) {
    case "left":
      return meter.of === undefined
        ? gt`${{ left: money(meter.left, meter.currency) }} left this month`
        : gt`${{ left: money(meter.left, meter.currency) }} left of ${{ total: money(meter.of, meter.currency) }} this month`;
    case "allowance":
      return gt`${{ total: money(meter.of, meter.currency) }} a month`;
    case "percent-left":
      return gt`${{ percent: meter.percent }}% left`;
    case "text":
      return meter.text;
    case "unlimited":
      return gt`Unlimited`;
  }
}

/** What a route line says: whether it is used, ready, or still needs its key, then its meter. */
function stateText(route: RouteLine, isDefault: boolean, gt: Gt): string {
  const readyHosts = route.hosts.filter((host) => host.setup.state === "ready").length;
  const parts: string[] = [];
  if (route.setup.state === "needs-setup" && readyHosts === 0) {
    parts.push(
      route.kind === "included-api"
        ? gt`Your plan includes API credits. Add an API key to use them.`
        : gt`Needs setup`,
    );
  } else if (route.setup.state === "unavailable" || route.setup.state === "unreported") {
    parts.push(gt`Not available on these hosts`);
  } else {
    parts.push(isDefault ? gt`Used by default` : gt`Ready`);
  }
  if (route.hostsDiffer && route.hosts.length > 1)
    parts.push(gt`ready on ${{ ready: readyHosts }} of ${{ hosts: route.hosts.length }} hosts`);
  const meter = meterText(routeMeter(route.windows), gt);
  if (meter) parts.push(meter);
  return parts.join(" · ");
}

/** The ways one subscription pays, as lines in its own card: never separate subscriptions. */
export function RouteLines({
  routes,
  defaultRouteId,
  actionsFor,
  onAction,
  title,
}: {
  readonly routes: ReadonlyArray<RouteLine>;
  readonly defaultRouteId: string | undefined;
  readonly actionsFor: (route: RouteLine) => ReadonlyArray<RouteLineAction>;
  readonly onAction: (route: RouteLine, action: RouteLineAction) => void;
  /** The card's heading; names the account where a provider has several. */
  readonly title?: string | undefined;
}) {
  const gt = useGT();
  if (routes.length < 2) return null;
  const chosen = defaultRouteId ?? routes.find((route) => route.kind === "plan")?.id ?? "plan";
  return (
    <div className="flex flex-col gap-3 rounded-xl border border-border bg-card p-4">
      <h3 className="text-sm font-medium text-foreground">{title ?? gt`Ways to pay`}</h3>
      <ul className="grid gap-3" aria-label={title ?? gt`Ways to pay`}>
        {routes.map((route) => (
          <li
            key={route.id}
            className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1"
            aria-label={route.label}
          >
            <div className="min-w-0 flex-1">
              <div className="text-sm text-foreground">{route.label}</div>
              <div className="text-xs text-muted-foreground">
                {stateText(route, route.id === chosen, gt)}
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              {actionsFor(route).map((action) => (
                <Button
                  key={action}
                  size="xs"
                  variant="outline"
                  onClick={() => onAction(route, action)}
                >
                  {action === "set-up" ? gt`Add API key` : gt`Use by default`}
                </Button>
              ))}
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}
