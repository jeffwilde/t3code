import type { EnvironmentId } from "@t3tools/contracts";
import {
  limitRoutes,
  providerDefaultRouteId,
  routeKeyMethodId,
  routeMeter,
  type LimitRoute,
  type RouteMeter,
} from "@t3tools/shared/subscriptionRoutes";
import { useGT } from "gt-react-native";

import { ControlPill } from "../../components/ui/ControlPill";
import { ListActionRow } from "../../components/ui/ListActionRow";
import { ListRowLayout } from "../../components/ui/ListRowLayout";
import type { useFleet } from "../connection/useFleetView";
import { runsOn, type Agent } from "./agents";
import { SettingsSection } from "./components/SettingsSection";
import type { useFleetOperationStarter } from "./FleetOperations";
import { ProviderAccount } from "./SettingsProviderAccountsRouteScreen";
import { useAgentFleetSignIn } from "./useAgentFleetSignIn";

type Gt = ReturnType<typeof useGT>;

const money = (amount: number, currency: string | undefined) =>
  new Intl.NumberFormat(undefined, {
    style: "currency",
    currency: currency ?? "USD",
    maximumFractionDigits: amount % 1 === 0 ? 0 : 2,
  }).format(amount);

/** "$74.50 left of $100 this month", in the user's words. */
export function routeMeterText(meter: RouteMeter | undefined, gt: Gt): string | undefined {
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

/** What a route line says: whether it is used, ready, or still needs its key. */
export function routeStateText(route: LimitRoute, isDefault: boolean, gt: Gt): string {
  const meter = routeMeterText(routeMeter(route.windows), gt);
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
  if (meter) parts.push(meter);
  return parts.join(" · ");
}

/**
 * The ways one agent's subscription pays, such as its plan and the API credits bundled with it:
 * which one the agent uses, adding the API key once for every host, and switching between them.
 */
export function AgentRoutesSection({
  agent,
  fleet,
  operations,
}: {
  readonly agent: Agent;
  readonly fleet: ReturnType<typeof useFleet>;
  readonly operations: ReturnType<typeof useFleetOperationStarter>;
}) {
  const gt = useGT();
  const running = agent.hosts.filter(runsOn);
  const main =
    running.find((host) => host.environment.environmentId === fleet.coordinator) ?? running[0];
  const limits = main?.provider.usageLimits;
  const routes =
    limits === undefined
      ? []
      : limitRoutes(
          limits,
          running.flatMap((host) =>
            host.provider.usageLimits
              ? [
                  {
                    host: {
                      environmentId: host.environment.environmentId,
                      label: host.environment.label,
                      instanceId: host.provider.instanceId,
                    },
                    limits: host.provider.usageLimits,
                  },
                ]
              : [],
          ),
        );
  const keyRoute = routes.find(
    (route) => main !== undefined && routeKeyMethodId(agent.driver, route) !== undefined,
  );
  const methodId = keyRoute ? routeKeyMethodId(agent.driver, keyRoute) : undefined;
  const keySignIn = useAgentFleetSignIn({
    fleet,
    operations,
    agentKey: agent.key,
    instanceId: main?.provider.instanceId,
    methodId,
  });
  if (main === undefined || routes.length < 2) return null;
  const defaultRouteId = providerDefaultRouteId(main.provider);
  const instanceId = main.provider.instanceId;
  // Every fleet host that runs the agent takes the choice, including ones this phone does not follow.
  const targets: EnvironmentId[] = [
    ...new Set([
      ...running.map((host) => host.environment.environmentId),
      ...(fleet.view?.model.agents
        .find((entry) => entry.key === agent.key)
        ?.hosts.filter((cell) => cell.provider?.installed === true && cell.provider.enabled)
        .map((cell) => cell.environmentId) ?? []),
    ]),
  ];
  const useByDefault = (route: LimitRoute) =>
    void operations.startOperation(
      { kind: "route.setup", instanceId, routeId: route.id, makeDefault: true },
      targets,
    );
  const ready = keySignIn?.status === "ready" ? keySignIn : undefined;
  const shared = ready?.plan.kind === "shared" ? ready.plan : undefined;
  const keyReady = keyRoute?.setup.state === "ready";
  return (
    <SettingsSection title={gt`Ways to pay`}>
      {routes.map((route) => {
        const isDefault = route.id === defaultRouteId;
        const choosable =
          !isDefault &&
          route.selectable &&
          route.setup.state === "ready" &&
          route.kind !== "via-harness";
        return (
          <ListRowLayout
            key={route.id}
            icon={route.kind === "plan" ? "person.crop.circle" : "ticket"}
            label={route.label}
            description={routeStateText(route, isDefault, gt)}
            accessory={
              choosable ? (
                <ControlPill
                  variant="pill"
                  label={gt`Use by default`}
                  accessibilityLabel={gt`Use ${{ route: route.label }} by default`}
                  onPress={() => useByDefault(route)}
                />
              ) : undefined
            }
          />
        );
      })}
      {shared !== undefined && ready !== undefined ? (
        ready.signingIn ? (
          <ListActionRow icon="xmark.circle.fill" label={gt`Cancel`} onPress={ready.cancel} />
        ) : (
          <ListActionRow
            icon={keyReady ? "pencil" : "plus"}
            label={keyReady ? gt`Change API key` : gt`Add API key`}
            description={gt`Entered once, shared with every host.`}
            onPress={() => void ready.signIn()}
          />
        )
      ) : null}
      {shared !== undefined ? (
        // The key form of the sign-in the row above started, on the host that keeps it.
        <ProviderAccount
          environment={main.environment}
          provider={main.provider}
          divider={false}
          stepsOnly
          showsSteps={(interactionId) => interactionId === shared.method.id}
          sharedMethodId={shared.method.id}
          onSignInStarted={ready!.shareWhenDone}
        />
      ) : null}
    </SettingsSection>
  );
}
