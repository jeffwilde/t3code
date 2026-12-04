import { hostSignIn, type HostSignIn, type HostSignInFields } from "@t3tools/client-runtime/fleet";
import { useFleetShares } from "./fleetShares";
import { ShareLeftBehind } from "./ShareLeftBehind";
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
import type { FleetOperation } from "@t3tools/contracts";

import { AppText as Text } from "../../components/ui/AppText";
import { ControlPill } from "../../components/ui/ControlPill";
import { ListRowLayout } from "../../components/ui/ListRowLayout";
import { Menu } from "../../components/ui/Menu";
import { RefreshControl } from "../../components/ui/RefreshControl";
import * as Dialog from "../../components/ui/Dialog";
import { ListActionRow } from "../../components/ui/ListActionRow";
import { ScreenScrollView } from "../../components/ui/ScreenScrollView";
import { m } from "../../i18n/messages";
import { environmentPresentations } from "../../state/presentation";
import { useEnvironmentQuery } from "../../state/query";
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
import { AgentRoutesSection } from "./AgentRoutesSection";

/** Route keys are entered under "Ways to pay", not under the agent's own sign-in. */
const ROUTE_KEY_METHOD_IDS: ReadonlySet<string> = new Set(["included-api-key", "studio-api-key"]);
import { canUpdateEnvironmentProvider } from "./environment-maintenance";

export function SettingsAgentDetailRouteScreen({
  route,
}: StaticScreenProps<{ readonly agentKey: string }>) {
  const gt = useGT();
  const { availableTargets } = useSettingsEnvironmentFilter();
  const permitted = useEnvironmentsWithScope(availableTargets, AuthProvidersManageScope);
  const providersByEnvironment = useAtomValue(environmentPresentations.providersByEnvironmentAtom);
  const insets = useSafeAreaInsets();
  const fleet = useFleet();
  const operations = useFleetOperationStarter(fleet.coordinator);
  const refreshProviders = useAtomCommand(serverEnvironment.refreshProviders, {
    reportFailure: false,
  });
  const [refreshing, setRefreshing] = useState(false);
  const key = route.params.agentKey;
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
        className="flex-1"
        contentInsetAdjustmentBehavior="automatic"
        contentContainerClassName="gap-6 px-5 pt-4"
        contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 18) + 18 }}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => void refresh()} />}
      >
        {agent === undefined ? (
          <Text className="text-foreground-muted">{gt`No connected host has this agent.`}</Text>
        ) : (
          <AgentDetail agent={agent} fleet={fleet} operations={operations} />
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
 * One agent: one sign-in for every host where the fleet shares it, each host's coverage, any API
 * key, the usage switch, Claude's extra accounts, and turning the agent on or off. Sign-in state
 * is read from the same live host snapshots its rows draw.
 */
export function AgentDetail({
  agent,
  fleet,
  operations,
}: {
  readonly agent: Agent;
  readonly fleet: ReturnType<typeof useFleet>;
  readonly operations: ReturnType<typeof useFleetOperationStarter>;
}) {
  const gt = useGT();
  const coordinator = fleet.coordinator;
  const fleetSignIn = useAgentFleetSignIn({
    fleet,
    operations,
    agentKey: agent.key,
    instanceId: agent.hosts[0]?.provider.instanceId,
  });
  const logout = useAtomCommand(serverEnvironment.logoutProviderAuth, { reportFailure: false });
  const lastOperation = operations.operationIds[0];
  const last = useEnvironmentQuery(
    coordinator !== null && lastOperation !== undefined
      ? serverEnvironment.fleetOperationState({
          environmentId: coordinator,
          input: { operationId: lastOperation },
        })
      : null,
  ).data as FleetOperation | null | undefined;
  const running = agent.hosts.filter(runsOn);
  const signedInHosts = running.filter((host) => host.provider.auth.status === "authenticated");
  const ready = fleetSignIn?.status === "ready" ? fleetSignIn : undefined;
  const shared = ready?.plan.kind === "shared" ? ready.plan : undefined;
  // A shared sign-in reaches every fleet host that runs the agent, including hosts this phone is
  // not connected to; the plan counts those from their records, live where the phone follows them.
  const count = shared !== undefined ? ready!.hosts : running.length;
  const signedIn = shared !== undefined ? ready!.signedIn : signedInHosts.length;
  // The host the sign-in runs on: the coordinator, or the first host that runs the agent.
  const coordinatorHost = running.find(
    (host) => host.environment.environmentId === (ready?.signInHost ?? coordinator),
  );
  const coordinatorSignedIn =
    shared !== undefined
      ? ready!.coordinatorSignedIn
      : coordinatorHost?.provider.auth.status === "authenticated";
  const remaining = count - signedIn;
  // Fleet hosts that run the agent but that this phone does not follow: shown from their records.
  const connected = new Set(agent.hosts.map((host) => host.environment.environmentId as string));
  const recordOnly =
    fleet.view?.model.agents
      .find((entry) => entry.key === agent.key)
      ?.hosts.filter(
        (cell) =>
          !connected.has(cell.environmentId) &&
          cell.provider?.installed === true &&
          cell.provider.enabled,
      ) ?? [];
  const agentProviders = [
    ...agent.hosts.map((host) => host.provider),
    ...recordOnly.map((cell) => cell.provider),
  ];
  const names = new Map(
    (fleet.view?.model.hosts ?? []).map(({ member }) => [
      member.environmentId as string,
      member.name,
    ]),
  );
  const signsIn = running.some(
    (host) =>
      host.provider.setup?.canAuthenticate === true || host.provider.driver === "acpRegistry",
  );
  // Each host signs in on its own only where the last share did not reach it.
  const shareMissed = new Set(
    last?.kind === "credential.propagate" && last.phase !== "running"
      ? Object.entries(last.hosts)
          .filter(([, host]) => host.phase !== "succeeded")
          .map(([environmentId]) => environmentId)
      : [],
  );
  const email = coordinatorHost?.provider.auth.email?.trim();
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
  const shares = useFleetShares();
  const share = shares.find((entry) =>
    agent.hosts.some((host) => host.provider.instanceId === entry.instanceId),
  );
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
  // Without an answer from the coordinator, each host signs in on its own.
  const perHost =
    fleetSignIn === null || fleetSignIn.status === "error" || ready?.plan.kind === "per-host";
  const sharing =
    ready?.sharePending === true ||
    (last?.kind === "credential.propagate" && last.phase === "running");
  const sentence =
    fleetSignIn?.status === "checking"
      ? gt`Checking sign-in…`
      : fleetSignIn?.status === "error"
        ? gt`Could not check your hosts.`
        : !signsIn
          ? gt`This agent has no sign-in to run from this phone.`
          : perHost
            ? gt`This agent keeps its sign-in on each host. Sign in on each host below.`
            : signedIn === 0
              ? gt`Sign in once. RoboCode shares it with ${plural(
                  { count },
                  { "=1": "your host", other: part`all ${{ count }} hosts` },
                )}.`
              : remaining > 0
                ? gt`Signed in on ${{ signedIn }} of ${{ count }} hosts.`
                : gt`Signed in on ${plural({ count }, { "=1": "your host", other: part`${{ count }} hosts` })}.`;
  return (
    <>
      {coordinator !== null
        ? operations.operationIds.map((operationId) => (
            <FleetOperationCard
              key={operationId}
              coordinator={operations.coordinatorOf(operationId) ?? coordinator}
              operationId={operationId}
              members={members}
              operations={operations}
              onSettled={fleet.refresh}
              agentLabel={agent.label}
              onAgentScreen
            />
          ))
        : null}
      {running.length > 0 ? (
        <SettingsSection title={gt`Sign-in`}>
          <Text className="px-4 pt-3 text-sm text-foreground-muted">{sentence}</Text>
          {/* While this page shows the share's own card, the card says it already. */}
          {share !== undefined && !operations.operationIds.includes(share.operationId) ? (
            <ShareLeftBehind
              onAgentPage
              share={share}
              agent={agent.label}
              driver={agent.driver}
              members={members}
              operations={operations}
            />
          ) : null}
          {fleetSignIn?.status === "error" ? (
            <ListActionRow
              icon="arrow.clockwise"
              label={gt`Try again`}
              onPress={fleetSignIn.retry}
            />
          ) : null}
          {shared !== undefined && ready !== undefined && !coordinatorSignedIn ? (
            ready.signingIn ? (
              <ListActionRow
                icon="xmark.circle.fill"
                label={gt`Cancel sign-in`}
                onPress={ready.cancel}
              />
            ) : (
              <ListActionRow
                icon="person.crop.circle"
                label={gt`Sign in to ${{ agent: agent.label }}`}
                onPress={() => void ready.signIn()}
              />
            )
          ) : null}
          {shared !== undefined && ready !== undefined && coordinatorSignedIn ? (
            <ListRowLayout
              icon="person.crop.circle"
              label={email ? gt`Signed in as ${{ account: maskEmail(email) }}` : gt`Signed in`}
              accessory={
                <Menu
                  accessible
                  accessibilityRole="button"
                  accessibilityLabel={gt`${{ agent: agent.label }} account options`}
                  actions={[
                    { id: "change", title: gt`Change account`, image: "person.crop.circle" },
                    {
                      id: "signOut",
                      title: gt`Sign out everywhere`,
                      image: "rectangle.portrait.and.arrow.right",
                      attributes: { destructive: true },
                    },
                  ]}
                  onPressAction={({ nativeEvent }) => {
                    if (nativeEvent.event === "change") void ready.signIn();
                    else if (nativeEvent.event === "signOut") signOutEverywhere();
                  }}
                >
                  <ControlPill
                    icon="ellipsis"
                    accessibilityLabel={gt`${{ agent: agent.label }} account options`}
                  />
                </Menu>
              }
            />
          ) : null}
          {shared !== undefined &&
          ready !== undefined &&
          coordinatorSignedIn &&
          remaining > 0 &&
          !sharing ? (
            <ListActionRow
              icon="person.2"
              label={gt`Share with the other ${plural(
                { remaining },
                { "=1": "host", other: part`${{ remaining }} hosts` },
              )}`}
              onPress={ready.shareNow}
            />
          ) : null}
          {shared !== undefined && coordinatorHost !== undefined ? (
            // The steps of the sign-in the button above started, on the coordinator.
            <ProviderAccount
              environment={coordinatorHost.environment}
              provider={coordinatorHost.provider}
              divider={false}
              stepsOnly
              showsSteps={(interactionId) =>
                interactionId === undefined || !ROUTE_KEY_METHOD_IDS.has(interactionId)
              }
              sharedMethodId={shared.method.id}
              onSignInStarted={ready!.shareWhenDone}
            />
          ) : null}
        </SettingsSection>
      ) : (
        <Text className="px-2 text-sm text-foreground-muted">
          {agent.hosts.some((host) => host.provider.installed)
            ? gt`Turned off on all hosts.`
            : gt`Not installed on any host.`}
        </Text>
      )}
      <SettingsSection title={gt`Hosts`}>
        {agent.hosts.map((host) =>
          perHost || shareMissed.has(host.environment.environmentId) ? (
            <ProviderAccount
              key={`${host.environment.environmentId}:${host.provider.instanceId}`}
              environment={host.environment}
              provider={host.provider}
              divider={false}
              label={host.environment.label}
              hideSignIn={fleetSignIn?.status === "checking"}
            />
          ) : (
            <AgentHostRow
              key={host.environment.environmentId}
              host={host}
              agentProviders={agentProviders}
            />
          ),
        )}
        {recordOnly.map((cell) => (
          <ListRowLayout
            key={cell.environmentId}
            icon="server.rack"
            label={names.get(cell.environmentId) ?? cell.environmentId}
            description={
              cell.provider === undefined
                ? gt`Host not paired with this phone`
                : gt`${{ state: signInLabel(hostSignIn(cell.provider, agentProviders), gt) }} · host not paired with this phone`
            }
          />
        ))}
      </SettingsSection>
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
      <AgentRoutesSection agent={agent} fleet={fleet} operations={operations} />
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

/** One host's copy of the agent: its state, and the one thing that would fix it here. */
function signInLabel(state: HostSignIn, gt: ReturnType<typeof useGT>): string {
  switch (state) {
    case "not-installed":
      return gt`Not installed`;
    case "off":
      return gt`Turned off`;
    case "signed-in":
      return gt`Signed in`;
    case "needs-sign-in":
      return gt`Needs sign-in`;
    case "unknown":
      return gt`Sign-in unknown`;
  }
}

function AgentHostRow({
  host,
  agentProviders,
}: {
  readonly host: Agent["hosts"][number];
  /** Every host's copy of this agent, so a host's sign-in reads the same as in Needs attention. */
  readonly agentProviders: ReadonlyArray<HostSignInFields | undefined>;
}) {
  const gt = useGT();
  const mutate = useAtomCommand(serverEnvironment.mutateProviderInstance, { reportFailure: false });
  const updateProvider = useAtomCommand(serverEnvironment.updateProvider, { reportFailure: false });
  const [pending, setPending] = useState(false);
  const { provider } = host;
  // Sign-in state first; an available update follows it.
  const signIn = signInLabel(hostSignIn(provider, agentProviders), gt);
  const state =
    provider.enabled && canUpdateEnvironmentProvider(provider)
      ? gt`${{ state: signIn }} · Update available`
      : signIn;
  const version = provider.installedVersion ?? provider.version;
  const act = async (run: () => Promise<unknown>) => {
    setPending(true);
    await run();
    setPending(false);
  };
  const action =
    provider.installed && !provider.enabled ? (
      <ControlPill
        variant="pill"
        label={gt`Turn on`}
        disabled={pending}
        onPress={() =>
          void act(() =>
            mutate({
              environmentId: host.environment.environmentId,
              input: {
                patch: {},
                providerInstanceMutation: {
                  operation: "upsert",
                  instanceId: provider.instanceId,
                  instance: withEnabled(
                    host.environment.serverConfig.settings.providerInstances[
                      provider.instanceId
                    ] ?? { driver: provider.driver },
                    true,
                  ),
                },
              },
            }),
          )
        }
      />
    ) : provider.enabled && canUpdateEnvironmentProvider(provider) ? (
      <ControlPill
        variant="pill"
        label={gt({ context: "button, updates an agent on one host" })`Update`}
        disabled={pending}
        onPress={() =>
          void act(() =>
            updateProvider({
              environmentId: host.environment.environmentId,
              input: { provider: provider.driver, instanceId: provider.instanceId },
            }),
          )
        }
      />
    ) : null;
  return (
    <ListRowLayout
      icon="server.rack"
      label={host.environment.label}
      description={version ? gt`${{ state }} · ${{ version }}` : state}
      accessory={action}
    />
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
