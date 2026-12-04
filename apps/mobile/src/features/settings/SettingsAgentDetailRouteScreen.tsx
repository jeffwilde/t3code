import { useAtomValue } from "@effect/atom-react";
import type { StaticScreenProps } from "@react-navigation/native";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  AuthProvidersManageScope,
  isManagedDriverAllowed,
  providerInstanceConfigEnabledFlag,
  type ProviderInstanceConfig,
} from "@t3tools/contracts";
import { isApiKeyAuth } from "@t3tools/shared/subscriptionAccounts";
import { part, plural, useGT } from "gt-react-native";
import { useState } from "react";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppText as Text } from "../../components/ui/AppText";
import * as Dialog from "../../components/ui/Dialog";
import { ListActionRow } from "../../components/ui/ListActionRow";
import { ScreenScrollView } from "../../components/ui/ScreenScrollView";
import { m } from "../../i18n/messages";
import { environmentPresentations } from "../../state/presentation";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentsWithScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { useFleet } from "../connection/useFleetView";
import { fleetAgents, runsOn, type Agent } from "./agents";
import { AddClaudeAccount, ClaudeAccount } from "./ClaudeAccounts";
import { CLAUDE_DRIVER } from "./claude-accounts";
import { SettingsScreen } from "./components/SettingsScreen";
import { SettingsSection } from "./components/SettingsSection";
import { FleetOperationCard, useFleetOperationStarter } from "./FleetOperations";
import { useSettingsEnvironmentFilter, type SettingsTarget } from "./settings-environment-filter";
import { ProviderAccount } from "./SettingsProviderAccountsRouteScreen";
import { AgentUsageSection } from "./UsageAccessSection";
import { useAgentFleetSignIn } from "./useAgentFleetSignIn";

export function SettingsAgentDetailRouteScreen({
  route,
}: StaticScreenProps<{ readonly agentKey: string }>) {
  const gt = useGT();
  const { availableTargets } = useSettingsEnvironmentFilter();
  const permitted = useEnvironmentsWithScope(availableTargets, AuthProvidersManageScope);
  const providersByEnvironment = useAtomValue(environmentPresentations.providersByEnvironmentAtom);
  const insets = useSafeAreaInsets();
  const agent = fleetAgents(
    availableTargets.filter((environment) => permitted.has(environment.environmentId)),
    providersByEnvironment,
  ).find((entry) => entry.key === route.params.agentKey);
  return (
    <SettingsScreen title={agent?.label ?? gt`Agent`}>
      <ScreenScrollView
        className="flex-1"
        contentInsetAdjustmentBehavior="automatic"
        contentContainerClassName="gap-6 px-5 pt-4"
        contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 18) + 18 }}
      >
        {agent === undefined ? (
          <Text className="text-foreground-muted">{gt`No connected host has this agent.`}</Text>
        ) : (
          <AgentDetail agent={agent} />
        )}
      </ScreenScrollView>
    </SettingsScreen>
  );
}

/**
 * One agent: one sign-in for every host where the fleet shares it, each host's coverage, any API
 * key, the usage switch, Claude's extra accounts, and turning the agent on or off.
 */
export function AgentDetail({ agent }: { readonly agent: Agent }) {
  const gt = useGT();
  const fleet = useFleet();
  const operations = useFleetOperationStarter(fleet.coordinator);
  const fleetSignIn = useAgentFleetSignIn({
    fleet,
    operations,
    driver: agent.driver,
    instanceId: agent.hosts[0]?.provider.instanceId,
  });
  const running = agent.hosts.filter(runsOn);
  const shared = fleetSignIn?.plan.kind === "shared" ? fleetSignIn.plan : undefined;
  const signedIn = fleetSignIn?.signedIn ?? 0;
  const count = fleetSignIn?.hosts ?? running.length;
  const remaining = count - signedIn;
  // A shared sign-in is signed in once, on the coordinator; the other hosts wait for it, and keep
  // their own sign-in only as the fallback once the coordinator has it.
  const coordinatorSignedIn = shared !== undefined && signedIn > 0;
  const subscription =
    shared !== undefined
      ? signedIn === 0
        ? gt`Sign in once. RoboCode shares it with ${plural(
            { count },
            { "=1": "your host", other: part`all ${{ count }} hosts` },
          )}.`
        : remaining > 0
          ? gt`Shared with ${{ signedIn }} of ${{ count }} hosts.`
          : gt`Shared with ${plural({ count }, { "=1": "your host", other: part`${{ count }} hosts` })}.`
      : gt`This agent keeps its sign-in on each host. Sign in on each host below.`;
  const apiKeys = agent.hosts.flatMap((host) =>
    host.extras
      .filter((extra) => isApiKeyAuth(extra.auth.type))
      .map((provider) => ({ environment: host.environment, provider })),
  );
  const claudeAccounts =
    agent.driver === CLAUDE_DRIVER
      ? agent.hosts.flatMap((host) =>
          host.extras
            .filter((extra) => !isApiKeyAuth(extra.auth.type))
            .map((provider) => ({ environment: host.environment, provider })),
        )
      : [];
  const members = fleet.view?.model.hosts.map((host) => host.member) ?? [];
  return (
    <>
      {fleet.coordinator !== null
        ? operations.operationIds.map((operationId) => (
            <FleetOperationCard
              key={operationId}
              coordinator={fleet.coordinator!}
              operationId={operationId}
              members={members}
            />
          ))
        : null}
      {running.length > 0 ? (
        <SettingsSection title={gt`Subscription`}>
          <Text className="px-4 pt-3 text-sm text-foreground-muted">{subscription}</Text>
          {shared !== undefined && coordinatorSignedIn && remaining > 0 ? (
            <ListActionRow
              icon="person.2"
              label={gt`Share with the other ${plural(
                { remaining },
                { "=1": "host", other: part`${{ remaining }} hosts` },
              )}`}
              onPress={fleetSignIn!.shareNow}
            />
          ) : null}
          {agent.hosts.map((host) => {
            const onCoordinator = shared?.signInHost === host.environment.environmentId;
            return (
              <ProviderAccount
                key={`${host.environment.environmentId}:${host.provider.instanceId}`}
                environment={host.environment}
                provider={host.provider}
                divider={false}
                label={host.environment.label}
                {...(onCoordinator
                  ? {
                      sharedMethodId: shared.method.id,
                      onSignInStarted: fleetSignIn!.shareWhenDone,
                    }
                  : {})}
                hideSignIn={shared !== undefined && !onCoordinator && !coordinatorSignedIn}
              />
            );
          })}
        </SettingsSection>
      ) : null}
      {apiKeys.length > 0 ? (
        <SettingsSection title={gt`API key`}>
          {apiKeys.map(({ environment, provider }) => (
            <ProviderAccount
              key={`${environment.environmentId}:${provider.instanceId}`}
              environment={environment}
              provider={provider}
              divider={false}
              hostLabel={environment.label}
            />
          ))}
        </SettingsSection>
      ) : null}
      <AgentUsageSection agent={agent} />
      {agent.driver === CLAUDE_DRIVER ? (
        <MoreClaudeAccounts
          accounts={claudeAccounts}
          environments={agent.hosts
            .map((host) => host.environment)
            .filter((environment) =>
              isManagedDriverAllowed(environment.serverConfig.managedPolicy, CLAUDE_DRIVER),
            )}
        />
      ) : null}
      <TurnAgentOnOrOff agent={agent} />
    </>
  );
}

/** Extra Claude accounts are an advanced choice: one collapsed row, then the host to add it on. */
function MoreClaudeAccounts({
  accounts,
  environments,
}: {
  readonly accounts: ReadonlyArray<{
    readonly environment: SettingsTarget;
    readonly provider: Agent["hosts"][number]["provider"];
  }>;
  readonly environments: ReadonlyArray<SettingsTarget>;
}) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  if (environments.length === 0 && accounts.length === 0) return null;
  return (
    <SettingsSection title={gt`More accounts`}>
      {open ? (
        <>
          {accounts.map(({ environment, provider }) => (
            <ClaudeAccount
              key={`${environment.environmentId}:${provider.instanceId}`}
              environment={environment}
              provider={provider}
            />
          ))}
          <Text className="px-4 pt-3 text-sm text-foreground-muted">
            {gt`Use a second ${{ provider: "Claude" }} account alongside the first. Pick the host it lives on.`}
          </Text>
          {environments.map((environment) => (
            <AddClaudeAccount key={environment.environmentId} environment={environment} />
          ))}
        </>
      ) : (
        <ListActionRow
          icon="chevron.down"
          label={gt`Add another ${{ provider: "Claude" }} account`}
          onPress={() => setOpen(true)}
        />
      )}
    </SettingsSection>
  );
}

/** Both switches a driver may read: the instance's own, and an `enabled` inside its config. */
function withEnabled(instance: ProviderInstanceConfig, enabled: boolean): ProviderInstanceConfig {
  const config = instance.config;
  return {
    ...instance,
    enabled,
    ...(providerInstanceConfigEnabledFlag(config) === undefined
      ? {}
      : { config: { ...(config as Record<string, unknown>), enabled } }),
  };
}

/** Turns the agent on or off on every host that has it, saving each host's own settings. */
function TurnAgentOnOrOff({ agent }: { readonly agent: Agent }) {
  const gt = useGT();
  const mutate = useAtomCommand(serverEnvironment.mutateProviderInstance, {
    reportFailure: false,
    reportDefect: false,
  });
  const [pending, setPending] = useState(false);
  const installed = agent.hosts.filter((host) => host.provider.installed);
  const on = agent.hosts.some(runsOn);
  const hosts = on ? agent.hosts.filter(runsOn) : installed.length > 0 ? installed : agent.hosts;
  const name = agent.label;

  async function setEnabled(enabled: boolean) {
    setPending(true);
    const results = await Promise.all(
      hosts.map((host) =>
        mutate({
          environmentId: host.environment.environmentId,
          input: {
            patch: {},
            providerInstanceMutation: {
              operation: "upsert",
              instanceId: host.provider.instanceId,
              instance: withEnabled(
                host.environment.serverConfig.settings.providerInstances[
                  host.provider.instanceId
                ] ?? {
                  driver: host.provider.driver,
                },
                enabled,
              ),
            },
          },
        }),
      ),
    );
    setPending(false);
    const failure = results.find(
      (result) => result._tag === "Failure" && !isAtomCommandInterrupted(result),
    );
    if (failure !== undefined && failure._tag === "Failure") {
      const cause = squashAtomCommandFailure(failure);
      Dialog.alert(
        enabled
          ? gt`Could not turn on ${{ agent: name }}`
          : gt`Could not turn off ${{ agent: name }}`,
        cause instanceof Error ? (errorDisplayMessage(cause, m) ?? cause.message) : "",
      );
    }
  }

  return (
    <SettingsSection>
      {on ? (
        <ListActionRow
          icon="slash.circle"
          tone="danger"
          label={gt`Turn off ${{ agent: name }}`}
          loading={pending}
          onPress={() =>
            Dialog.alert(
              gt`Turn off ${{ agent: name }}?`,
              gt`Running ${{ agent: name }} threads stop on every host. History is kept.`,
              [
                { text: gt`Cancel`, style: "cancel" },
                {
                  text: gt`Turn off`,
                  style: "destructive",
                  onPress: () => void setEnabled(false),
                },
              ],
            )
          }
        />
      ) : (
        <ListActionRow
          icon="slash.circle"
          label={gt`Turn on ${{ agent: name }}`}
          loading={pending}
          onPress={() => void setEnabled(true)}
        />
      )}
    </SettingsSection>
  );
}
