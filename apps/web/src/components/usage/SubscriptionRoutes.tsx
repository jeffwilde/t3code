import { useNavigate } from "@tanstack/react-router";
import { routeKeyMethodId } from "@t3tools/shared/subscriptionRoutes";
import type { LimitAccount } from "@t3tools/shared/usageLimits";
import { useGT } from "gt-react";
import { useState } from "react";

import { usePrimaryEnvironmentId } from "../../state/environments";
import { useAppFleetClient } from "../fleet/appFleetClient";
import { startFleetOperation } from "../fleet/fleetModels";
import { runFleet } from "../fleet/fleetRun";
import { providerClients } from "../settings/providerDriverMeta";
import { RouteLines, type RouteLine } from "./RouteLines";

/** Subscriptions with more than one way to pay. */
export function accountsWithRoutes(accounts: readonly LimitAccount[]): readonly LimitAccount[] {
  return accounts.filter((account) => account.routes.some(isReportedExtraRoute));
}

/** A way to pay beyond the plan that a host reports; an older server's implied one stays a card. */
const isReportedExtraRoute = (route: LimitAccount["routes"][number]) =>
  route.kind !== "plan" && route.setup.state !== "unreported";

/** Routes beyond the plan: each draws once, as a line of its subscription, not as a pool card. */
export function cardRouteIds(accounts: readonly LimitAccount[]): ReadonlySet<string> {
  return new Set(
    accountsWithRoutes(accounts).flatMap((account) =>
      account.routes.filter(isReportedExtraRoute).map((route) => route.id),
    ),
  );
}

/**
 * The API credit a subscription bundles, inside its Limits section. Choosing it makes every
 * host's agent pay with it; setting it up opens that agent's settings, where its key is entered.
 */
export function SubscriptionRoutesCard({ account }: { readonly account: LimitAccount }) {
  const gt = useGT();
  const navigate = useNavigate();
  const client = useAppFleetClient();
  const coordinator = usePrimaryEnvironmentId();
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const plan = account.routes.find((route) => route.kind === "plan");
  const paying = account.defaultRouteId ?? plan?.id ?? "plan";
  const hosts = account.routes.flatMap((route) => route.hosts);
  // Setup runs on the coordinator where it runs the agent; the key is then shared from there.
  const host = hosts.find((entry) => entry.environmentId === coordinator) ?? hosts[0];
  const agent = providerClients.get(account.driver)?.label ?? String(account.driver);
  const payWith = async (route: RouteLine) => {
    if (client === null || coordinator === null || host === undefined || pending) return;
    setPending(true);
    setError(null);
    const hosts = [
      ...new Set(account.routes.flatMap((line) => line.hosts.map((h) => h.environmentId))),
    ];
    const result = await runFleet(
      startFleetOperation(
        client,
        coordinator,
        { kind: "route.setup", instanceId: host.instanceId, routeId: route.id, makeDefault: true },
        hosts,
      ),
    );
    setPending(false);
    if (!result.ok) setError(result.message ?? gt`Your hosts did not take that change. Try again.`);
  };
  const share = async (route: RouteLine) => {
    const from = route.hosts.find((entry) => entry.setup.state === "ready");
    const methodId = routeKeyMethodId(account.driver, route);
    if (client === null || from === undefined || methodId === undefined || pending) return;
    setPending(true);
    setError(null);
    const result = await runFleet(
      startFleetOperation(
        client,
        from.environmentId,
        {
          kind: "credential.propagate",
          instanceId: from.instanceId,
          methodId,
          mode: "fleet-replicable",
        },
        route.hosts.map((entry) => entry.environmentId),
      ),
    );
    setPending(false);
    if (!result.ok) setError(result.message ?? gt`Your hosts did not take that change. Try again.`);
  };
  return (
    <div className="flex flex-col gap-2">
      <RouteLines
        routes={account.routes}
        payingRouteId={paying}
        onPayWith={
          client !== null && coordinator !== null ? (route) => void payWith(route) : undefined
        }
        changeLabel={gt`Change how ${{ agent }} pays`}
        onShare={client !== null ? (route) => void share(route) : undefined}
        onChange={() =>
          void navigate({
            to: "/settings/providers",
            search: host ? { environmentId: host.environmentId, instanceId: host.instanceId } : {},
          })
        }
      />
      {error ? (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      ) : null}
    </div>
  );
}
