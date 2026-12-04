import {
  routeCoverage,
  routeMeter,
  type LimitRoute,
  type RouteMeter,
} from "@t3tools/shared/subscriptionRoutes";
import { useGT } from "gt-react";

import { Button } from "../ui/button";

/** One way a subscription pays for usage, as `limitRoutes` reports it. */
export type RouteLine = LimitRoute;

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
      return gt`${{ total: money(meter.of, meter.currency) }} a month · add an admin key to see what's left`;
    case "percent-left":
      return gt`${{ percent: meter.percent }}% left`;
    case "text":
      return meter.text;
    case "unlimited":
      return gt`Unlimited`;
  }
}

/** "On apex only", "On 3 of 5 hosts": said only where hosts differ. */
function coverageText(route: RouteLine, gt: Gt): string | undefined {
  const { ready, missing } = routeCoverage(route);
  if (ready.length === 0 || missing.length === 0) return undefined;
  return ready.length <= 2
    ? gt`On ${{ hosts: ready.join(" and ") }} only`
    : gt`On ${{ ready: ready.length }} of ${{ hosts: route.hosts.length }} hosts`;
}

/** One line about a way to pay: in use, where it works, what is left; or that it is not set up. */
export function routeStateText(route: RouteLine, paying: boolean, gt: Gt): string {
  const meter = routeMeter(route.windows);
  const { ready } = routeCoverage(route);
  if (ready.length === 0 && route.setup.state === "needs-setup") {
    return meter?.kind === "allowance"
      ? gt`${{ total: money(meter.of, meter.currency) }} a month. Not set up yet.`
      : gt`Not set up yet.`;
  }
  if (ready.length === 0 && route.setup.state !== "ready") return gt`Not available`;
  return [paying ? gt`Paying with this` : undefined, coverageText(route, gt), meterText(meter, gt)]
    .filter((part): part is string => part !== undefined)
    .join(" · ");
}

/**
 * The API credit a subscription bundles, as lines inside its Limits section. Each line reads its
 * state; the only choice here is which way pays, offered once every host can pay that way.
 */
export function RouteLines({
  routes,
  payingRouteId,
  onPayWith,
  onChange,
  changeLabel,
  onShare,
}: {
  readonly routes: ReadonlyArray<RouteLine>;
  /** The route the agent pays with: the owner's choice, else its plan. */
  readonly payingRouteId: string;
  /** Absent where this client cannot change the fleet. */
  readonly onPayWith?: ((route: RouteLine) => void) | undefined;
  /** Opens the agent's settings, where its API key is entered. */
  readonly onChange: () => void;
  readonly changeLabel: string;
  /** Shares the key from a host that has it with the hosts that do not. */
  readonly onShare?: ((route: RouteLine) => void) | undefined;
}) {
  const gt = useGT();
  const plan = routes.find((route) => route.kind === "plan");
  const extra = routes.filter(
    (route) => route.kind !== "plan" && route.setup.state !== "unreported",
  );
  if (extra.length === 0) return null;
  const payingExtra = plan !== undefined && payingRouteId !== plan.id;
  return (
    <div className="flex flex-col gap-3 rounded-xl border border-border bg-card p-4">
      <ul className="grid gap-3">
        {extra.map((route) => {
          const paying = route.id === payingRouteId;
          const used = route.windows[0];
          const coverage = routeCoverage(route);
          const canPay =
            !paying &&
            onPayWith !== undefined &&
            route.selectable &&
            route.kind !== "via-harness" &&
            routeCoverage(route).everywhere;
          return (
            <li key={route.id} className="grid gap-1.5" aria-label={route.label}>
              <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
                <div className="min-w-0 flex-1">
                  <div className="text-sm font-medium text-foreground">{route.label}</div>
                  <div className="text-xs text-muted-foreground">
                    {routeStateText(route, paying, gt)}
                  </div>
                </div>
                {canPay ? (
                  <Button size="xs" variant="outline" onClick={() => onPayWith(route)}>
                    {gt`Pay with this`}
                  </Button>
                ) : null}
                {coverage.ready.length > 0 && coverage.missing.length > 0 && onShare ? (
                  <Button size="xs" variant="outline" onClick={() => onShare(route)}>
                    {coverage.missing.length <= 2
                      ? gt`Share the key with ${{ hosts: coverage.missing.join(" and ") }}`
                      : gt`Share the key with every host`}
                  </Button>
                ) : null}
                {coverage.ready.length === 0 && route.setup.state === "needs-setup" ? (
                  <Button size="xs" variant="outline" onClick={onChange}>
                    {gt`Set up API credits`}
                  </Button>
                ) : null}
              </div>
              {used?.meter === "amount" && typeof used.remainingAmount === "number" ? (
                <div className="h-1.5 overflow-hidden rounded-full bg-muted">
                  <div
                    className="h-full rounded-full bg-foreground/40"
                    style={{ width: `${Math.max(0, 100 - used.usedPercent)}%` }}
                  />
                </div>
              ) : null}
            </li>
          );
        })}
      </ul>
      <div className="flex flex-wrap items-center gap-2">
        {payingExtra && onPayWith !== undefined && plan !== undefined ? (
          <Button size="xs" variant="outline" onClick={() => onPayWith(plan)}>
            {gt`Pay with the plan instead`}
          </Button>
        ) : null}
        {extra.some((route) => routeCoverage(route).ready.length > 0) ? (
          <Button size="xs" variant="ghost" onClick={onChange}>
            {changeLabel}
          </Button>
        ) : null}
      </div>
    </div>
  );
}
