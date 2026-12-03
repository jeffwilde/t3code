import type {
  EnvironmentId,
  ProviderBurnRoute,
  ServerProviderUsageWindow,
} from "@t3tools/contracts";
import { T, useGT } from "gt-react";

import { Button } from "../ui/button";

/** One way a subscription pays for usage, as W6's `limitRoutes` reports it. */
export interface RouteLine extends ProviderBurnRoute {
  readonly windows: ReadonlyArray<ServerProviderUsageWindow>;
  readonly hosts: ReadonlyArray<{
    readonly environmentId: EnvironmentId;
    readonly label: string;
    readonly setup: ProviderBurnRoute["setup"];
    readonly selectable: boolean;
  }>;
  /** Only then is each host's state shown. */
  readonly hostsDiffer: boolean;
}

export type RouteLineAction = "set-up" | "use-by-default";

/** The route lines inside one subscription card: never separate subscriptions or agents (S7). */
export function RouteLines({
  routes,
  defaultRouteId,
  actionsFor,
  onAction,
}: {
  readonly routes: ReadonlyArray<RouteLine>;
  readonly defaultRouteId: string | undefined;
  readonly actionsFor: (route: RouteLine) => ReadonlyArray<RouteLineAction>;
  readonly onAction: (route: RouteLine, action: RouteLineAction) => void;
}) {
  const gt = useGT();
  if (routes.length < 2) return null;
  return (
    <ul className="grid gap-2" aria-label={gt`Ways this subscription pays`}>
      {routes.map((route) => (
        <li key={route.id} className="grid gap-1 text-sm" aria-label={route.label}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-foreground">
              {route.label}
              {route.id === (defaultRouteId ?? "plan") ? (
                <span className="ml-2 text-xs text-muted-foreground">
                  <T>Default</T>
                </span>
              ) : null}
            </span>
            <span className="flex flex-wrap items-center gap-1.5">
              <span className="text-xs text-muted-foreground">
                <SetupState state={route.setup.state} />
              </span>
              {actionsFor(route).map((action) => (
                <Button
                  key={action}
                  size="xs"
                  variant="outline"
                  onClick={() => onAction(route, action)}
                >
                  {action === "set-up" ? gt`Set up` : gt`Use by default`}
                </Button>
              ))}
            </span>
          </div>
          {route.windows.length > 0 ? (
            <ul className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
              {route.windows.map((window) => (
                <li key={window.id}>
                  {window.meter === undefined
                    ? gt`${{ window: window.label }}: ${{ left: Math.max(0, 100 - Math.round(window.usedPercent)) }}% left`
                    : typeof window.remainingAmount === "string"
                      ? gt`${{ window: window.label }}: ${{ left: window.remainingAmount }}`
                      : window.label}
                </li>
              ))}
            </ul>
          ) : null}
          {route.hostsDiffer ? (
            <ul className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
              {route.hosts.map((host) => (
                <li key={host.environmentId}>
                  {host.label}: <SetupState state={host.setup.state} />
                </li>
              ))}
            </ul>
          ) : null}
        </li>
      ))}
    </ul>
  );
}

function SetupState({ state }: { readonly state: ProviderBurnRoute["setup"]["state"] }) {
  const gt = useGT();
  switch (state) {
    case "ready":
      return gt`Ready`;
    case "needs-setup":
      return gt`Needs setup`;
    case "unreported":
      return gt`Not reported`;
    case "unavailable":
      return gt`Not available`;
  }
}
