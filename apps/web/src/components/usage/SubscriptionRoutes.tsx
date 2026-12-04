import { useNavigate } from "@tanstack/react-router";
import { limitRouteActions } from "@t3tools/shared/subscriptionRoutes";
import type { LimitAccount } from "@t3tools/shared/usageLimits";
import { useGT } from "gt-react";
import { useState } from "react";

import { usePrimaryEnvironmentId } from "../../state/environments";
import { useAppFleetClient } from "../fleet/appFleetClient";
import { startFleetOperation } from "../fleet/fleetModels";
import { runFleet } from "../fleet/fleetRun";
import { RouteLines, type RouteLine, type RouteLineAction } from "./RouteLines";

/** Subscriptions with more than one way to pay; their other routes draw in their own card. */
export function accountsWithRoutes(accounts: readonly LimitAccount[]): readonly LimitAccount[] {
  return accounts.filter((account) => account.routes.length > 1);
}

/** Routes beyond the plan: their windows show in the subscription's "Ways to pay" card. */
export function cardRouteIds(accounts: readonly LimitAccount[]): ReadonlySet<string> {
  return new Set(
    accountsWithRoutes(accounts).flatMap((account) =>
      account.routes.filter((route) => route.kind !== "plan").map((route) => route.id),
    ),
  );
}

/**
 * One subscription's ways to pay inside its Limits section. "Use by default" makes every host's
 * agent spend that route; "Add API key" opens the agent's sign-in, where the key is entered.
 */
export function SubscriptionRoutesCard({
  account,
  showAccount,
}: {
  readonly account: LimitAccount;
  readonly showAccount: boolean;
}) {
  const gt = useGT();
  const navigate = useNavigate();
  const client = useAppFleetClient();
  const coordinator = usePrimaryEnvironmentId();
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const defaultRouteId =
    account.defaultRouteId ?? account.routes.find((route) => route.kind === "plan")?.id;
  const canChoose = client !== null && coordinator !== null;
  const onAction = async (route: RouteLine, action: RouteLineAction) => {
    if (action === "set-up") {
      void navigate({ to: "/settings/providers" });
      return;
    }
    const instanceId = route.hosts[0]?.instanceId;
    if (!canChoose || instanceId === undefined || pending) return;
    setPending(true);
    setError(null);
    const result = await runFleet(
      startFleetOperation(
        client,
        coordinator,
        { kind: "route.setup", instanceId, routeId: route.id, makeDefault: true },
        route.hosts.map((host) => host.environmentId),
      ),
    );
    setPending(false);
    if (!result.ok) setError(result.message ?? gt`Your hosts did not take that change. Try again.`);
  };
  return (
    <div className="flex flex-col gap-2">
      <RouteLines
        routes={account.routes}
        defaultRouteId={defaultRouteId}
        title={
          showAccount && account.email ? gt`Ways to pay · ${{ account: account.email }}` : undefined
        }
        actionsFor={(route) =>
          limitRouteActions(route, defaultRouteId).filter(
            (action) => action === "set-up" || canChoose,
          )
        }
        onAction={(route, action) => void onAction(route, action)}
      />
      {error ? (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      ) : null}
    </div>
  );
}
