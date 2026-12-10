import { useAtomValue } from "@effect/atom-react";
import { useNavigation, type StaticScreenProps } from "@react-navigation/native";
import {
  hasAbsoluteBinaryPath,
  hostsHeaderText,
  shownBinaryPath,
  shownInstallTitle,
} from "@t3tools/client-runtime/fleet";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  AuthProvidersManageScope,
  EnvironmentId,
  isManagedDriverAllowed,
  providerInstanceConfigEnabledFlag,
  type ProviderInstanceConfig,
} from "@t3tools/contracts";
import { isApiKeyAuth } from "@t3tools/shared/subscriptionAccounts";
import { useGT, useMessages } from "gt-react-native";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { View, type ScrollViewInstance } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppText as Text } from "../../components/ui/AppText";
import { ControlPill } from "../../components/ui/ControlPill";
import { Menu } from "../../components/ui/Menu";
import { RefreshControl } from "../../components/ui/RefreshControl";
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
import { useFleetOperationStarter } from "./FleetOperations";
import { useSettingsEnvironmentFilter, type SettingsTarget } from "./settings-environment-filter";
import { ProviderAccount } from "./SettingsProviderAccountsRouteScreen";
import { AgentUsageSection } from "./UsageAccessSection";
import { AgentBillingSection } from "./AgentRoutesSection";
import { AgentSignInCard } from "./AgentSignInCard";
import { useAgentSignIn, type AgentSignIn, type AgentSignInHost } from "./agentSignIn";

export function SettingsAgentDetailRouteScreen({
  route,
}: StaticScreenProps<{
  readonly agentKey: string;
  readonly signIn?: boolean;
  /** Opens the page scrolled to this section, such as Billing from Usage's "Set up". */
  readonly section?: "billing";
  /** Limits' Sign in names this method (`claude-host-login`). */
  readonly methodId?: string;
  /** Limits' Sign in names this host. */
  readonly environmentId?: string;
}>) {
  const gt = useGT();
  const { availableTargets } = useSettingsEnvironmentFilter();
  const permitted = useEnvironmentsWithScope(availableTargets, AuthProvidersManageScope);
  const providersByEnvironment = useAtomValue(environmentPresentations.providersByEnvironmentAtom);
  const insets = useSafeAreaInsets();
  const fleet = useFleet();
  const navigation = useNavigation();
  const operations = useFleetOperationStarter(fleet.coordinator);
  const refreshProviders = useAtomCommand(serverEnvironment.refreshProviders, {
    reportFailure: false,
  });
  const [refreshing, setRefreshing] = useState(false);
  const key = route.params.agentKey;
  const scroll = useRef<ScrollViewInstance>(null);
  const scrolledToBilling = useRef(false);
  // A card names an agent by its instance; any of the agent's instances opens it.
  const agent = fleetAgents(
    availableTargets.filter((environment) => permitted.has(environment.environmentId)),
    providersByEnvironment,
  ).find(
    (entry) =>
      entry.key === key ||
      entry.hosts.some(
        (host) =>
          host.provider.instanceId === key || host.extras.some((extra) => extra.instanceId === key),
      ),
  );
  const refresh = async () => {
    setRefreshing(true);
    fleet.refresh();
    await Promise.all(
      (agent?.hosts ?? []).map((host) =>
        refreshProviders({ environmentId: host.environment.environmentId, input: {} }),
      ),
    );
    setRefreshing(false);
  };
  return (
    <SettingsScreen title={agent?.label ?? gt`Agent`}>
      <ScreenScrollView
        ref={scroll}
        className="flex-1"
        contentInsetAdjustmentBehavior="automatic"
        contentContainerClassName="gap-6 px-5 pt-4"
        contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 18) + 18 }}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => void refresh()} />}
      >
        {agent === undefined ? (
          <Text className="text-foreground-muted">{gt`No connected host has this agent.`}</Text>
        ) : (
          <AgentDetail
            agent={agent}
            fleet={fleet}
            operations={operations}
            startSignIn={route.params.signIn === true}
            methodId={route.params.methodId}
            environmentId={
              route.params.environmentId === undefined
                ? undefined
                : EnvironmentId.make(route.params.environmentId)
            }
            // Started once: coming back to the page never starts it again.
            onSignInStarted={() =>
              navigation.setParams({
                signIn: undefined,
                methodId: undefined,
                environmentId: undefined,
              })
            }
            onBillingLayout={(y) => {
              if (route.params.section !== "billing" || scrolledToBilling.current) return;
              scrolledToBilling.current = true;
              scroll.current?.scrollTo({ y, animated: true });
            }}
          />
        )}
      </ScreenScrollView>
    </SettingsScreen>
  );
}

/** "j•••@c•••.com": enough to tell accounts apart, tap to reveal the rest. */
export function maskEmail(email: string): string {
  const [user = "", domain = ""] = email.split("@");
  const dot = domain.lastIndexOf(".");
  const host = dot > 0 ? domain.slice(0, dot) : domain;
  const tld = dot > 0 ? domain.slice(dot) : "";
  return `${user.slice(0, 1)}•••@${host.slice(0, 1)}•••${tld}`;
}

/**
 * One agent, in a fixed order whatever its state: the Sign-in card, Hosts, Billing, the usage
 * switch, More accounts, and turning the agent off. Everything reads the hosts' last known state;
 * nothing waits on a check.
 */
export function AgentDetail({
  agent,
  fleet,
  operations,
  startSignIn = false,
  methodId,
  environmentId,
  onSignInStarted,
  onBillingLayout,
}: {
  readonly agent: Agent;
  readonly fleet: ReturnType<typeof useFleet>;
  readonly operations: ReturnType<typeof useFleetOperationStarter>;
  /** Opened from Needs attention's Sign in: the sign-in starts here, once. */
  readonly startSignIn?: boolean;
  readonly methodId?: string | undefined;
  readonly environmentId?: EnvironmentId | undefined;
  readonly onSignInStarted?: () => void;
  /** Where Billing starts in the page, for opening the page there. */
  readonly onBillingLayout?: (y: number) => void;
}) {
  const gt = useGT();
  const instanceId = agent.hosts[0]?.provider.instanceId;
  const signIn = useAgentSignIn({
    fleet,
    operations,
    agentKey: agent.key,
    instanceId,
    connected: agent.hosts.map((host) => ({
      environmentId: host.environment.environmentId,
      label: host.environment.label,
      provider: host.provider,
    })),
    ...(methodId !== undefined ? { methodId } : {}),
    ...(environmentId !== undefined ? { environmentId } : {}),
  });
  const started = useRef(false);
  const startNamedSignIn = useEffectEvent(() => {
    started.current = true;
    onSignInStarted?.();
    void signIn.signIn();
  });
  const signInHost = signIn.signInHost;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Needs attention's Sign in names this sign-in; it starts once, when the page can run it
  useEffect(() => {
    if (!startSignIn || started.current || signInHost === undefined) return;
    startNamedSignIn();
  }, [startSignIn, signInHost]);
  const logout = useAtomCommand(serverEnvironment.logoutProviderAuth, { reportFailure: false });
  const running = agent.hosts.filter(runsOn);
  const signedInHosts = running.filter((host) => host.provider.auth.status === "authenticated");
  const claudeAccounts =
    agent.driver === CLAUDE_DRIVER
      ? agent.hosts.flatMap((host) =>
          host.extras
            .filter((extra) => !isApiKeyAuth(extra.auth.type))
            .map((provider) => ({ environment: host.environment, provider })),
        )
      : [];
  const signOutEverywhere = () =>
    Dialog.alert(
      gt`Sign out of ${{ agent: agent.label }} everywhere?`,
      gt`Running ${{ agent: agent.label }} threads stop on every host. History is kept.`,
      [
        { text: gt`Cancel`, style: "cancel" },
        {
          text: gt`Sign out`,
          style: "destructive",
          onPress: () =>
            void Promise.all(
              signedInHosts.map((host) =>
                logout({
                  environmentId: host.environment.environmentId,
                  input: { instanceId: host.provider.instanceId },
                }),
              ),
            ).then(() => fleet.refresh()),
        },
      ],
    );
  return (
    <>
      {running.length > 0 && (signIn.signsIn || signIn.source !== undefined) && !signIn.perHost ? (
        <AgentSignInCard
          agent={agent.label}
          instanceId={instanceId}
          signIn={signIn}
          onSignOutEverywhere={signOutEverywhere}
        />
      ) : running.length === 0 ? (
        <Text className="px-2 text-sm text-foreground-muted">
          {agent.hosts.some((host) => host.provider.installed)
            ? gt`Turned off on all hosts.`
            : gt`Not installed on any host.`}
        </Text>
      ) : null}
      <AgentHostsSection agent={agent} signIn={signIn} />
      <View onLayout={(event) => onBillingLayout?.(event.nativeEvent.layout.y)}>
        <AgentBillingSection agent={agent} fleet={fleet} operations={operations} />
      </View>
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
      {agent.hosts.some((host) => host.provider.installed) ? (
        <TurnAgentOnOrOff agent={agent} />
      ) : null}
    </>
  );
}

/** The fleet's version of the agent: the one most hosts run. */
function fleetVersionOf(versions: ReadonlyArray<string>): string | undefined {
  const counts = new Map<string, number>();
  for (const version of versions) counts.set(version, (counts.get(version) ?? 0) + 1);
  return [...counts.entries()].sort((left, right) => right[1] - left[1])[0]?.[0];
}

/** Hosts in alphabetical order, each with its sign-in in place; share progress shows here. */
function AgentHostsSection({
  agent,
  signIn,
}: {
  readonly agent: Agent;
  readonly signIn: AgentSignIn;
}) {
  const messages = useMessages();
  const version = fleetVersionOf(
    signIn.hosts.flatMap((host) =>
      host.version !== undefined && host.state !== "not-installed" ? [host.version] : [],
    ),
  );
  const connected = new Map(
    agent.hosts.map((host) => [host.environment.environmentId as string, host]),
  );
  // A newer version any host knows of: its advisory, or the fleet record's upstream latest.
  const latest = agent.hosts.flatMap((host) =>
    host.provider.versionAdvisory?.status === "behind_latest" &&
    host.provider.versionAdvisory.latestVersion
      ? [host.provider.versionAdvisory.latestVersion]
      : [],
  );
  return (
    <SettingsSection title={hostsHeaderText(agent.label, version, latest, messages)}>
      {signIn.hosts.map((row) => {
        const host = connected.get(row.environmentId);
        return signIn.perHost && host !== undefined && runsOn(host) ? (
          <ProviderAccount
            key={`${row.environmentId}:${host.provider.instanceId}`}
            environment={host.environment}
            provider={host.provider}
            divider={false}
            label={row.name}
          />
        ) : (
          <AgentHostRow
            key={row.environmentId}
            row={row}
            host={host}
            fleetVersion={version}
            onRetry={() => void signIn.shareToHosts([row.environmentId])}
          />
        );
      })}
    </SettingsSection>
  );
}

function hostRowText(
  row: AgentSignInHost,
  fleetVersion: string | undefined,
  gt: ReturnType<typeof useGT>,
): string {
  switch (row.state) {
    case "sharing":
      return gt`Sharing…`;
    case "share-failed":
      return gt`Couldn't share`;
    case "off":
      return gt`Turned off`;
    case "not-installed":
      return gt`Not installed`;
    case "not-signed-in":
      return gt`Not signed in`;
    case "not-responding":
      return row.observedAt === undefined
        ? gt`Not responding`
        : gt`Not responding · last seen ${{ time: new Date(row.observedAt).toLocaleString(undefined, { dateStyle: "short", timeStyle: "short" }) }}`;
    case "signed-in":
      return row.version !== undefined && fleetVersion !== undefined && row.version !== fleetVersion
        ? gt`Signed in · ${{ version: row.version }}, differs from fleet`
        : gt`Signed in`;
  }
}

/** One host's copy of the agent: its state, and only what fixes it here. */
function AgentHostRow({
  row,
  host,
  fleetVersion,
  onRetry,
}: {
  readonly row: AgentSignInHost;
  readonly host: Agent["hosts"][number] | undefined;
  readonly fleetVersion: string | undefined;
  readonly onRetry: () => void;
}) {
  const gt = useGT();
  const mutate = useAtomCommand(serverEnvironment.mutateProviderInstance, { reportFailure: false });
  const [pending, setPending] = useState(false);
  const provider = host?.provider;
  const instanceConfig =
    host === undefined || provider === undefined
      ? undefined
      : (host.environment.serverConfig.settings?.providerInstances?.[provider.instanceId] ?? {
          driver: provider.driver,
        });
  const save = async (instance: ProviderInstanceConfig) => {
    if (host === undefined || provider === undefined) return;
    setPending(true);
    await mutate({
      environmentId: host.environment.environmentId,
      input: {
        patch: {},
        providerInstanceMutation: {
          operation: "upsert",
          instanceId: provider.instanceId,
          instance,
        },
      },
    });
    setPending(false);
  };
  const others = provider?.otherInstalls ?? [];
  const configured = (instanceConfig?.config as { binaryPath?: unknown } | undefined)?.binaryPath;
  const picked = shownBinaryPath(configured);
  const configuredBinary = hasAbsoluteBinaryPath(configured);
  const unnamedInstall = gt`Another install`;
  const accessory =
    row.state === "share-failed" ? (
      <Text
        accessibilityRole="button"
        className="text-sm font-t3-medium text-primary"
        onPress={onRetry}
      >
        {gt`Retry`}
      </Text>
    ) : row.state === "off" && instanceConfig !== undefined ? (
      <Text
        accessibilityRole="button"
        className="text-sm font-t3-medium text-primary"
        onPress={pending ? undefined : () => void save(withEnabled(instanceConfig, true))}
      >
        {gt`Turn on`}
      </Text>
    ) : (others.length > 0 || configuredBinary) && instanceConfig !== undefined ? (
      // Other copies of the agent on this host: offered, never switched to on their own.
      <Menu
        accessible
        accessibilityRole="button"
        accessibilityLabel={gt`Other installs on ${{ host: row.name }}`}
        title={gt`Other installs on ${{ host: row.name }}`}
        actions={[
          ...others.map((install) => ({
            id: install.path,
            title: shownInstallTitle(install.label, install.version, unnamedInstall),
          })),
          ...(configuredBinary ? [{ id: "fleet", title: gt`Use the fleet's version` }] : []),
        ]}
        onPressAction={({ nativeEvent }) => {
          const config = { ...(instanceConfig.config as Record<string, unknown> | undefined) };
          if (nativeEvent.event === "fleet") delete config.binaryPath;
          else config.binaryPath = nativeEvent.event;
          void save({ ...instanceConfig, config });
        }}
      >
        <ControlPill
          icon="ellipsis"
          disabled={pending}
          accessibilityLabel={gt`Other installs on ${{ host: row.name }}`}
        />
      </Menu>
    ) : null;
  // One line per host, every row alike: the name left, its state right, then a fixed slot for
  // the one thing that fixes it here.
  const state =
    picked !== null
      ? gt`${{ state: hostRowText(row, fleetVersion, gt) }} · uses ${{ path: picked }}`
      : hostRowText(row, fleetVersion, gt);
  return (
    <View
      accessible
      accessibilityLabel={`${row.name}: ${state}`}
      className="min-h-11 flex-row items-center gap-3 px-4 py-1.5"
    >
      <Text className="shrink-0 text-base text-foreground" numberOfLines={1}>
        {row.name}
      </Text>
      <Text className="min-w-0 flex-1 text-right text-sm text-foreground-muted" numberOfLines={1}>
        {state}
      </Text>
      {accessory}
    </View>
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
          icon="checkmark.circle"
          label={gt`Turn on ${{ agent: name }}`}
          loading={pending}
          onPress={() => void setEnabled(true)}
        />
      )}
    </SettingsSection>
  );
}
