import type { ProviderInstanceConfig } from "@t3tools/contracts";
import {
  limitRoutes,
  providerDefaultRouteId,
  routeCoverage,
  routeKeyMethodId,
} from "@t3tools/shared/subscriptionRoutes";
import { useAtomValue } from "@effect/atom-react";
import { usageAgents } from "@t3tools/client-runtime/usage";
import { useGT } from "gt-react-native";
import { useState } from "react";
import { Pressable, View } from "react-native";
import * as WebBrowser from "expo-web-browser";

import { AppText as Text } from "../../components/ui/AppText";
import { ControlPill } from "../../components/ui/ControlPill";
import { ListActionRow } from "../../components/ui/ListActionRow";
import { ListRowLayout } from "../../components/ui/ListRowLayout";
import { Menu } from "../../components/ui/Menu";
import { environmentPresentations } from "../../state/presentation";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import type { useFleet } from "../connection/useFleetView";
import { runsOn, type Agent } from "./agents";
import { SettingsSection } from "./components/SettingsSection";
import type { useFleetOperationStarter } from "./FleetOperations";
import {
  defaultRouteChoices,
  harnessRouteName,
  perChatChoiceText,
  PER_AGENT_ROUTE_DRIVERS,
  routeInventoryRow,
  routeName,
  withNewChatDefault,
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
  // The plan's allowance comes from the same model as the Usage tab, so both say the same number.
  const presentations = useAtomValue(environmentPresentations.presentationsWithProvidersAtom);
  const [openedAt] = useState(() => Date.now());
  const usageLine = usageAgents(presentations, openedAt)
    .find((entry) => entry.driver === agent.driver)
    ?.lines.find((line) => line.kind === "allowance");
  const allowance =
    usageLine?.kind === "allowance" && usageLine.value.kind === "percent"
      ? { left: usageLine.value.left, label: usageLine.label, resetsAt: usageLine.resetsAt }
      : undefined;
  const mutate = useAtomCommand(serverEnvironment.mutateProviderInstance, {
    reportFailure: false,
    reportDefect: false,
  });
  const [savingDefault, setSavingDefault] = useState(false);
  const [defaultFailure, setDefaultFailure] = useState<string | null>(null);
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

  // One default for the whole fleet: a change every host applies, delivered again to a host that
  // is offline when it starts. Without a fleet, each connected host saves it itself.
  const fleetHosts =
    fleet.view?.model.agents
      .find((entry) => entry.key === agent.key)
      ?.hosts.filter((cell) => cell.provider?.installed === true && cell.provider.enabled)
      .map((cell) => cell.environmentId) ?? [];
  const setDefault = async (routeId: string) => {
    setSavingDefault(true);
    setDefaultFailure(null);
    if (fleet.coordinator !== null && fleetHosts.length > 0) {
      await operations.startOperation(
        {
          kind: "route.setup",
          instanceId: main.provider.instanceId,
          routeId,
          makeDefault: true,
        },
        fleetHosts,
        fleetHosts,
        fleet.coordinator,
        setDefaultFailure,
      );
    } else {
      await Promise.all(
        running.map((host) =>
          mutate({
            environmentId: host.environment.environmentId,
            input: {
              patch: {},
              providerInstanceMutation: {
                operation: "upsert",
                instanceId: host.provider.instanceId,
                instance: withNewChatDefault(
                  host.environment.serverConfig.settings?.providerInstances?.[
                    host.provider.instanceId
                  ] ?? { driver: host.provider.driver },
                  routeId,
                ),
              },
            },
          }),
        ),
      );
    }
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
            now: openedAt,
            ...(allowance === undefined ? {} : { allowance }),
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
          // The way to pay on the left, what is left on it on the right.
          <View
            key={route.id}
            accessible
            accessibilityLabel={row.text}
            className="min-h-12 flex-row items-center gap-3 px-4 py-2.5"
          >
            <Text className="shrink-0 text-base text-foreground" numberOfLines={1}>
              {row.label}
            </Text>
            <Text
              className="min-w-0 flex-1 text-right text-sm text-foreground-muted"
              numberOfLines={1}
            >
              {row.value ?? ""}
            </Text>
            {setsUp ? (
              <ControlPill
                variant="pill"
                label={gt({ context: "button, sets up a way to pay" })`Set up`}
                onPress={() => void ready?.signIn()}
              />
            ) : null}
          </View>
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
        <Text className="px-4 pt-2 text-sm text-danger-foreground">{ready.failure}</Text>
      ) : null}
      {defaultFailure !== null ? (
        <Text className="px-4 pt-2 text-sm text-danger-foreground">{defaultFailure}</Text>
      ) : null}
      {PER_AGENT_ROUTE_DRIVERS.has(agent.driver) ? (
        <OpenCodeAgentRoutes agent={agent} main={main} />
      ) : perChatChoiceText(choices.length, gt) !== undefined ? (
        <Text className="px-4 pb-3 pt-2 text-sm text-foreground-muted">
          {perChatChoiceText(choices.length, gt)}
        </Text>
      ) : null}
    </SettingsSection>
  );
}

/** OpenCode's built-in agents and subagents; the user's own appear once they have a model. */
const OPENCODE_AGENTS: ReadonlyArray<string> = ["build", "plan", "general", "explore"];

/**
 * OpenCode runs each agent and subagent on a model of its own, so each can pay its own way: a
 * subagent on API credit while the chat spends the plan. "Same as the chat" leaves it to the chat.
 */
function OpenCodeAgentRoutes({
  agent,
  main,
}: {
  readonly agent: Agent;
  readonly main: Agent["hosts"][number];
}) {
  const gt = useGT();
  const mutate = useAtomCommand(serverEnvironment.mutateProviderInstance, {
    reportFailure: false,
    reportDefect: false,
  });
  const [saving, setSaving] = useState(false);
  const running = agent.hosts.filter(runsOn);
  const instanceOf = (host: Agent["hosts"][number]): ProviderInstanceConfig =>
    host.environment.serverConfig.settings?.providerInstances?.[host.provider.instanceId] ?? {
      driver: host.provider.driver,
    };
  const current = agentModelsOf(instanceOf(main));
  const routes = (main.provider.usageLimits?.routes ?? []).filter(
    (route) => harnessRouteName(route.id, gt) !== undefined && (route.models?.length ?? 0) > 0,
  );
  if (routes.length === 0) return null;
  const choices = routes.flatMap((route) =>
    (route.models ?? []).map((slug) => {
      const model = main.provider.models.find((entry) => entry.slug === slug);
      return {
        slug,
        title: `${model?.name ?? slug} · ${harnessRouteName(route.id, gt, { short: true })}`,
      };
    }),
  );
  const names = [...new Set([...OPENCODE_AGENTS, ...Object.keys(current)])];
  // Every host that runs OpenCode gets the same choice, so a subagent pays the same way anywhere.
  const save = async (name: string, slug: string | null) => {
    setSaving(true);
    await Promise.all(
      running.map((host) => {
        const instance = instanceOf(host);
        const models = { ...agentModelsOf(instance) };
        if (slug === null) delete models[name];
        else models[name] = slug;
        return mutate({
          environmentId: host.environment.environmentId,
          input: {
            patch: {},
            providerInstanceMutation: {
              operation: "upsert",
              instanceId: host.provider.instanceId,
              instance: {
                ...instance,
                config: {
                  ...(instance.config as Record<string, unknown> | undefined),
                  agentModels: models,
                },
              },
            },
          },
        });
      }),
    );
    setSaving(false);
  };
  return (
    <>
      <Text className="px-4 pt-3 text-sm text-foreground-muted">
        {gt`Each ${{ agent: agent.label }} agent and subagent can run on its own model and way to pay.`}
      </Text>
      {names.map((name) => {
        const chosen = choices.find((choice) => choice.slug === current[name]);
        return (
          <ListRowLayout
            key={name}
            label={name}
            accessory={
              <Menu
                accessible
                accessibilityRole="button"
                accessibilityLabel={gt`Model for the ${{ name }} agent`}
                actions={[
                  {
                    id: "",
                    title: gt`Same as the chat`,
                    state: chosen === undefined ? ("on" as const) : ("off" as const),
                  },
                  ...choices.map((choice) => ({
                    id: choice.slug,
                    title: choice.title,
                    state: choice.slug === chosen?.slug ? ("on" as const) : ("off" as const),
                  })),
                ]}
                onPressAction={({ nativeEvent }) =>
                  void save(name, nativeEvent.event === "" ? null : nativeEvent.event)
                }
              >
                <ControlPill
                  variant="pill"
                  disabled={saving}
                  label={chosen?.title ?? gt`Same as the chat`}
                />
              </Menu>
            }
          />
        );
      })}
    </>
  );
}

function agentModelsOf(instance: ProviderInstanceConfig): Record<string, string> {
  const config = instance.config as { readonly agentModels?: unknown } | undefined;
  const models = config?.agentModels;
  if (models === null || typeof models !== "object") return {};
  return Object.fromEntries(
    Object.entries(models as Record<string, unknown>).filter(
      (entry): entry is [string, string] => typeof entry[1] === "string",
    ),
  );
}
