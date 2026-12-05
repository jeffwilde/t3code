import type { ProviderInstanceConfig } from "@t3tools/contracts";
import {
  limitRoutes,
  providerDefaultRouteId,
  routeCoverage,
  routeKeyMethodId,
} from "@t3tools/shared/subscriptionRoutes";
import { useGT } from "gt-react-native";
import { useState } from "react";
import { Pressable, View } from "react-native";
import * as WebBrowser from "expo-web-browser";

import { AppText as Text } from "../../components/ui/AppText";
import { ControlPill } from "../../components/ui/ControlPill";
import { ListActionRow } from "../../components/ui/ListActionRow";
import { ListRowLayout } from "../../components/ui/ListRowLayout";
import { Menu } from "../../components/ui/Menu";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import type { useFleet } from "../connection/useFleetView";
import { runsOn, type Agent } from "./agents";
import { SettingsSection } from "./components/SettingsSection";
import type { useFleetOperationStarter } from "./FleetOperations";
import {
  defaultRouteChoices,
  oneRoutePerChatText,
  routeInventoryRow,
  routeName,
} from "./routeWording";
import { ProviderAccount } from "./SettingsProviderAccountsRouteScreen";
import { useAgentFleetSignIn } from "./useAgentFleetSignIn";

export { routeName } from "./routeWording";

/** Where each provider's keys are made, and what that account is called. */
const KEY_CONSOLE: Readonly<Record<string, { readonly name: string; readonly url: string }>> = {
  codex: { name: "OpenAI Platform", url: "https://platform.openai.com/api-keys" },
  claudeAgent: { name: "Anthropic Console", url: "https://platform.claude.com/settings/keys" },
  mistral: { name: "Mistral AI Studio", url: "https://console.mistral.ai/api-keys" },
};

/**
 * Agent page > Billing: every way this agent can pay, as an inventory with no switch. The route a
 * chat spends is picked in the composer's model picker; this section only sets the default for
 * new chats when the agent has more than one route.
 */
export function AgentBillingSection({
  agent,
  fleet,
  operations,
}: {
  readonly agent: Agent;
  readonly fleet: ReturnType<typeof useFleet>;
  readonly operations: ReturnType<typeof useFleetOperationStarter>;
}) {
  const gt = useGT();
  const mutate = useAtomCommand(serverEnvironment.mutateProviderInstance, {
    reportFailure: false,
    reportDefect: false,
  });
  const [savingDefault, setSavingDefault] = useState(false);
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
  if (main === undefined || routes.length === 0) return null;
  const ready = keySignIn?.status === "ready" ? keySignIn : undefined;
  const shared = ready?.plan.kind === "shared" ? ready.plan : undefined;
  const coverage = keyRoute ? routeCoverage(keyRoute) : undefined;
  const mainHasKey =
    keyRoute?.hosts.find((host) => host.environmentId === main.environment.environmentId)?.setup
      .state === "ready";
  const console = KEY_CONSOLE[agent.driver];
  const choices = defaultRouteChoices(routes);
  const defaultId = providerDefaultRouteId(main.provider);
  const defaultRoute = choices.find((route) => route.id === defaultId) ?? choices[0];

  // The default is each host's own setting: every running host gets the same one.
  const setDefault = async (routeId: string) => {
    setSavingDefault(true);
    await Promise.all(
      running.map((host) => {
        const instance: ProviderInstanceConfig = host.environment.serverConfig.settings
          .providerInstances[host.provider.instanceId] ?? { driver: host.provider.driver };
        return mutate({
          environmentId: host.environment.environmentId,
          input: {
            patch: {},
            providerInstanceMutation: {
              operation: "upsert",
              instanceId: host.provider.instanceId,
              instance: { ...instance, defaultRouteId: routeId },
            },
          },
        });
      }),
    );
    setSavingDefault(false);
    fleet.refresh();
  };

  return (
    <SettingsSection title={gt`Billing`}>
      {routes.map((route) => {
        const { ready: readyOn } = routeCoverage(route);
        const row = routeInventoryRow(
          {
            driver: agent.driver,
            route,
            hosts: route.hosts.length,
            ready: readyOn.length,
            needsSetup: route.setup.state === "needs-setup",
            windows: route.windows,
          },
          gt,
        );
        const setsUp =
          row.setUp &&
          route === keyRoute &&
          ready !== undefined &&
          shared !== undefined &&
          !ready.signingIn;
        return (
          <ListRowLayout
            key={route.id}
            label={row.text}
            accessory={
              setsUp ? (
                <ControlPill
                  variant="pill"
                  label={gt({ context: "button, sets up a way to pay" })`Set up`}
                  onPress={() => void ready?.signIn()}
                />
              ) : null
            }
          />
        );
      })}
      {choices.length > 1 && defaultRoute !== undefined ? (
        <ListRowLayout
          label={gt`Default for new chats`}
          accessory={
            <Menu
              accessible
              accessibilityRole="button"
              accessibilityLabel={gt`Default for new chats`}
              actions={choices.map((route) => ({
                id: route.id,
                title: routeName(agent.driver, route, gt),
                state: route.id === defaultRoute.id ? ("on" as const) : ("off" as const),
              }))}
              onPressAction={({ nativeEvent }) => {
                if (nativeEvent.event !== defaultRoute.id) void setDefault(nativeEvent.event);
              }}
            >
              <ControlPill
                variant="pill"
                disabled={savingDefault}
                label={routeName(agent.driver, defaultRoute, gt)}
              />
            </Menu>
          }
        />
      ) : null}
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
      {shared !== undefined && ready !== undefined && !ready.signingIn && coverage?.ready.length ? (
        <ListActionRow
          icon="pencil"
          label={gt`Change API key`}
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
        // The key form of the setup started above, on the host that keeps it.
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
      {ready?.failure ? (
        <Text className="px-4 pt-2 text-sm text-danger">{ready.failure}</Text>
      ) : null}
      <Text className="px-4 pb-3 pt-2 text-sm text-foreground-muted">
        {oneRoutePerChatText(agent.label, gt)}
      </Text>
    </SettingsSection>
  );
}
