import type { EnvironmentId } from "@t3tools/contracts";
import {
  limitRoutes,
  providerDefaultRouteId,
  routeCoverage,
  routeKeyMethodId,
  routeMeter,
  type LimitRoute,
  type RouteMeter,
} from "@t3tools/shared/subscriptionRoutes";
import { useGT } from "gt-react-native";
import { Pressable, View } from "react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { ListActionRow } from "../../components/ui/ListActionRow";
import * as WebBrowser from "expo-web-browser";
import type { useFleet } from "../connection/useFleetView";
import { runsOn, type Agent } from "./agents";
import { SettingsSection } from "./components/SettingsSection";
import type { useFleetOperationStarter } from "./FleetOperations";
import { routeInUseText, routeName } from "./routeWording";

export { routeName } from "./routeWording";
import { ProviderAccount } from "./SettingsProviderAccountsRouteScreen";
import { useAgentFleetSignIn } from "./useAgentFleetSignIn";

type Gt = ReturnType<typeof useGT>;

/** Where each provider's keys are made, and what that account is called. */
const KEY_CONSOLE: Readonly<Record<string, { readonly name: string; readonly url: string }>> = {
  codex: { name: "OpenAI Platform", url: "https://platform.openai.com/api-keys" },
  claudeAgent: { name: "Anthropic Console", url: "https://platform.claude.com/settings/keys" },
  mistral: { name: "Mistral AI Studio", url: "https://console.mistral.ai/api-keys" },
};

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

/** Where the key is when only some hosts have it, and how to fix that: said only where hosts differ. */
function coverageText(route: LimitRoute, gt: Gt): string | undefined {
  const { ready, missing } = routeCoverage(route);
  if (ready.length === 0 || missing.length === 0) return undefined;
  return ready.length <= 2
    ? gt`Key on ${{ hosts: ready.join(" and ") }} only. Share it to switch.`
    : gt`Key on ${{ ready: ready.length }} of ${{ hosts: route.hosts.length }} hosts. Share it to switch.`;
}

/** One line about a way to pay: where it works, what is left; or that it is not set up. */
export function routeStateText(route: LimitRoute, gt: Gt): string {
  const meter = routeMeter(route.windows);
  const { ready } = routeCoverage(route);
  if (ready.length === 0 && route.setup.state === "needs-setup") {
    return meter?.kind === "allowance"
      ? gt`${{ total: money(meter.of, meter.currency) }} a month. Not set up yet.`
      : gt`Not set up yet.`;
  }
  if (ready.length === 0 && route.setup.state !== "ready") return gt`Not available`;
  // The checkmark says which one is in use.
  return [coverageText(route, gt), meterText(meter, gt)]
    .filter((part): part is string => part !== undefined)
    .join(" · ");
}

/**
 * How one agent pays: its plan and the API credit bundled with it. Choosing a way applies on every
 * host, and only once every host can pay that way; the key is entered once and shared.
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
  const keyRoute = routes.find((route) => routeKeyMethodId(agent.driver, route) !== undefined);
  const methodId = keyRoute ? routeKeyMethodId(agent.driver, keyRoute) : undefined;
  const keySignIn = useAgentFleetSignIn({
    fleet,
    operations,
    agentKey: agent.key,
    instanceId: main?.provider.instanceId,
    methodId,
  });
  if (main === undefined || routes.length < 2) return null;
  const paying = providerDefaultRouteId(main.provider);
  const payingRoute = routes.find((route) => route.id === paying);
  const instanceId = main.provider.instanceId;
  const targets: EnvironmentId[] = [
    ...new Set([
      ...running.map((host) => host.environment.environmentId),
      ...(fleet.view?.model.agents
        .find((entry) => entry.key === agent.key)
        ?.hosts.filter((cell) => cell.provider?.installed === true && cell.provider.enabled)
        .map((cell) => cell.environmentId) ?? []),
    ]),
  ];
  const payWith = (route: LimitRoute) =>
    void operations.startOperation(
      { kind: "route.setup", instanceId, routeId: route.id, makeDefault: true },
      targets,
    );
  const ready = keySignIn?.status === "ready" ? keySignIn : undefined;
  const shared = ready?.plan.kind === "shared" ? ready.plan : undefined;
  const coverage = keyRoute ? routeCoverage(keyRoute) : undefined;
  const mainHasKey =
    keyRoute?.hosts.find((host) => host.environmentId === main.environment.environmentId)?.setup
      .state === "ready";
  const console = KEY_CONSOLE[agent.driver];
  return (
    <SettingsSection title={gt`Billing`}>
      {payingRoute !== undefined ? (
        <Text className="px-4 pt-3 text-sm text-foreground-muted">
          {routeInUseText(agent.driver, payingRoute, gt)}
        </Text>
      ) : null}
      {routes.map((route) => {
        const isPaying = route.id === paying;
        const choosable =
          !isPaying &&
          route.selectable &&
          route.kind !== "via-harness" &&
          routeCoverage(route).everywhere;
        // A way that is not set up anywhere starts its setup when tapped.
        const setsUp =
          route === keyRoute &&
          routeCoverage(route).ready.length === 0 &&
          ready !== undefined &&
          shared !== undefined &&
          !ready.signingIn;
        return (
          <Pressable
            key={route.id}
            accessibilityRole="radio"
            accessibilityState={{ checked: isPaying, disabled: !choosable && !isPaying }}
            accessibilityLabel={routeName(agent.driver, route, gt)}
            accessibilityHint={
              choosable ? gt`Uses this on every host` : setsUp ? gt`Set up API credit` : undefined
            }
            disabled={!choosable && !setsUp}
            onPress={() => (setsUp ? void ready?.signIn() : payWith(route))}
            className="min-h-16 flex-row items-center gap-3 px-4 py-3"
          >
            <View className="size-6 items-center justify-center">
              <SymbolView
                name={isPaying ? "checkmark.circle.fill" : "circle"}
                size={22}
                tintColorClassName="accent-icon"
              />
            </View>
            <View className="min-w-0 flex-1">
              <Text className="text-base text-foreground">
                {routeName(agent.driver, route, gt)}
              </Text>
              <Text className="text-sm text-foreground-muted">{routeStateText(route, gt)}</Text>
            </View>
          </Pressable>
        );
      })}
      {shared !== undefined &&
      ready !== undefined &&
      !ready.signingIn &&
      mainHasKey &&
      coverage !== undefined &&
      coverage.missing.length > 0 ? (
        <ListActionRow
          icon="person.2"
          label={
            coverage.missing.length <= 2
              ? gt`Share the key with ${{ hosts: coverage.missing.join(" and ") }}`
              : gt`Share the key with every host`
          }
          onPress={ready.shareNow}
        />
      ) : null}
      {shared !== undefined && ready !== undefined && !ready.signingIn ? (
        <ListActionRow
          icon={coverage?.ready.length ? "pencil" : "plus"}
          label={coverage?.ready.length ? gt`Change API key` : gt`Set up API credit`}
          onPress={() => void ready.signIn()}
        />
      ) : null}
      {shared !== undefined && ready?.signingIn ? (
        <View className="gap-2 px-4 pt-3">
          <Text className="text-sm text-foreground">
            {console
              ? gt`Paste a key from the ${{ console: console.name }} account linked to your ${{ agent: agent.label }} plan. RoboCode shares it with every host.`
              : gt`Paste the key. RoboCode shares it with every host.`}
          </Text>
          <Text className="text-sm text-foreground-muted">
            {gt`The admin key is optional. It lets RoboCode show how much credit is left.`}
          </Text>
          {console ? (
            <Pressable
              accessibilityRole="link"
              className="min-h-11 justify-center"
              // An in-app tab: closing it comes back to this form with its fields intact.
              onPress={() => void WebBrowser.openBrowserAsync(console.url)}
            >
              <Text className="text-sm font-t3-medium text-primary">
                {gt`Open ${{ console: console.name }}`}
              </Text>
            </Pressable>
          ) : null}
        </View>
      ) : null}
      {shared !== undefined ? (
        // The key form of the sign-in started above, on the host that keeps it.
        <ProviderAccount
          environment={main.environment}
          provider={main.provider}
          divider={false}
          stepsOnly
          showsSteps={(interactionId) => interactionId === shared.method.id}
          submitLabel={gt`Save and share`}
          sharedMethodId={shared.method.id}
          onSignInStarted={ready!.shareWhenDone}
        />
      ) : null}
      {shared !== undefined && ready?.signingIn ? (
        <ListActionRow icon="xmark.circle.fill" label={gt`Cancel`} onPress={ready.cancel} />
      ) : null}
    </SettingsSection>
  );
}
