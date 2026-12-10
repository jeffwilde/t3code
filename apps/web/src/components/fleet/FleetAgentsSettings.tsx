import { useAtomValue } from "@effect/atom-react";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  agentStatus,
  agentStatusTextAfterShare,
  fleetAgents,
  hasAbsoluteBinaryPath,
  hostsHeaderText,
  runsOn,
  shownBinaryPath,
  shownInstallTitle,
  splitAgents,
  withAgentEnabled,
  type Agent,
  type AgentCell,
  type AgentHostTarget,
} from "@t3tools/client-runtime/fleet";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  AuthProvidersManageScope,
  type EnvironmentId,
  type FleetOperation,
  isManagedDriverAllowed,
  isUsageAccessOn,
  type ProviderInstanceConfig,
  type ServerConfig,
} from "@t3tools/contracts";
import { limitRoutes, routeCoverage } from "@t3tools/shared/subscriptionRoutes";
import { isApiKeyAuth } from "@t3tools/shared/subscriptionAccounts";
import { Link } from "@tanstack/react-router";
import { ChevronLeftIcon, ChevronRightIcon, EllipsisIcon } from "lucide-react";
import { T, useGT, useMessages } from "gt-react";
import { AsyncResult, Atom } from "effect/reactivity";
import { useEffect, useEffectEvent, useRef, useState } from "react";

import { fleetPrivateWeb } from "../../fleetPrivate";
import { m } from "../../i18n/messages";
import { ensureLocalApi } from "../../localApi";
import { useEnvironmentProviders, useEnvironments } from "../../state/environments";
import { environmentServerConfigsAtom, serverEnvironment } from "../../state/server";
import { useEnvironmentsWithScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { ProviderInstanceIcon } from "../chat/ProviderInstanceIcon";
import { ProviderAuthenticationSection } from "../settings/ProviderAuthenticationSection";
import { SettingsPageContainer, SettingsRow, SettingsSection } from "../settings/settingsLayout";
import { Button } from "../ui/button";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { Switch } from "../ui/switch";
import { useSaveUsageAccess } from "../usage/UsageAccessDialog";
import { PROVIDER_PRESENTATION } from "../usage/usageProviders";
import { FleetAttentionSection } from "./FleetAttention";
import { FleetClientContext, useFleetClient } from "./fleetClient";
import { AgentSignInCard } from "./AgentSignInCard";
import { FleetChanges } from "./FleetChanges";
import { routeInventoryRow } from "./billingWording";
import { useAgentSignIn, type AgentSignIn, type AgentSignInHost } from "./useAgentSignIn";
import { operationModel } from "./fleetModels";
import { useFleetAtom } from "./fleetRun";
import { useFleet, type Fleet } from "./useFleet";
import { useFleetOperations, type FleetOperations } from "./useFleetOperations";

const NO_SHARE = Atom.make(AsyncResult.initial<FleetOperation, unknown>(false)).pipe(
  Atom.withLabel("fleet-agent-row:no-share"),
);

/** A connected host with its settings loaded, as the agent screens need it. */
export interface AgentTarget extends AgentHostTarget {
  readonly serverConfig: ServerConfig;
}

type WebAgent = Agent<AgentTarget>;

/** The connected hosts whose agents this session may change, and the ones it may only view. */
function useAgentTargets() {
  const { environments } = useEnvironments();
  const configs = useAtomValue(environmentServerConfigsAtom);
  const targets: AgentTarget[] = environments.flatMap((environment) => {
    const serverConfig = configs.get(environment.environmentId);
    return serverConfig === undefined
      ? []
      : [{ environmentId: environment.environmentId, label: environment.label, serverConfig }];
  });
  const permitted = useEnvironmentsWithScope(targets, AuthProvidersManageScope);
  return {
    targets,
    permitted: targets.filter((target) => permitted.has(target.environmentId)),
  };
}

/**
 * Settings > Agents in RoboCode: what needs attention, one row per agent, then the agents no host
 * runs. `agentKey` opens one agent's screen instead. The phone shows the same screens.
 */
export function FleetAgentsSettings({
  agentKey,
  startSignIn = false,
  section,
  methodId,
  signInEnvironmentId,
}: {
  readonly agentKey?: string | undefined;
  /** Opened from Needs attention's Sign in: the agent's sign-in starts once. */
  readonly startSignIn?: boolean;
  /** The section to open at, such as Billing from Usage's Set up. */
  readonly section?: "billing" | undefined;
  /** Limits' Sign in names this method. Absent: the agent's shared sign-in method. */
  readonly methodId?: string | undefined;
  /** Limits' Sign in names this host. */
  readonly signInEnvironmentId?: EnvironmentId | undefined;
}) {
  const fleet = useFleet();
  const operations = useFleetOperations(fleet);
  const { targets, permitted } = useAgentTargets();
  const providers = useEnvironmentProviders();
  const agents = fleetAgents(permitted, providers);
  // The agent on fleet hosts this app does not follow, as their records say.
  const followed = new Set<string>(targets.map((target) => target.environmentId));
  const elsewhere = (entry: WebAgent): ReadonlyArray<AgentCell> =>
    (fleet.view?.agents.find((cells) => cells.key === entry.key)?.hosts ?? []).flatMap((cell) =>
      followed.has(cell.environmentId) || cell.provider === undefined ? [] : [cell.provider],
    );
  // A card names an agent by its instance; any of the agent's instances opens it.
  const agent =
    agentKey === undefined
      ? undefined
      : agents.find(
          (entry) =>
            entry.key === agentKey ||
            entry.hosts.some(
              (host) =>
                host.provider.instanceId === agentKey ||
                host.extras.some((extra) => extra.instanceId === agentKey),
            ),
        );
  return (
    <FleetClientContext value={fleet.fleetClient}>
      <SettingsPageContainer>
        {agentKey === undefined ? (
          <AgentList
            fleet={fleet}
            operations={operations}
            agents={agents}
            elsewhere={elsewhere}
            hasHosts={targets.length > 0}
            someHidden={permitted.length < targets.length}
          />
        ) : (
          <>
            <BackToAgents />
            {agent === undefined ? (
              <p className="px-3 text-sm text-muted-foreground sm:px-4">
                <T>No connected host has this agent.</T>
              </p>
            ) : (
              <AgentDetail
                key={agent.key}
                agent={agent}
                fleet={fleet}
                operations={operations}
                startSignIn={startSignIn}
                section={section}
                methodId={methodId}
                signInEnvironmentId={signInEnvironmentId}
              />
            )}
          </>
        )}
      </SettingsPageContainer>
    </FleetClientContext>
  );
}

function BackToAgents() {
  return (
    <Link
      to="/settings/providers"
      search={{}}
      className="inline-flex w-fit items-center gap-1 px-3 text-sm text-muted-foreground hover:text-foreground sm:px-4"
    >
      <ChevronLeftIcon className="size-4" />
      <T>All agents</T>
    </Link>
  );
}

function useRefreshAgents(fleet: Fleet, hosts: ReadonlyArray<{ readonly environmentId: string }>) {
  const refreshProviders = useAtomCommand(serverEnvironment.refreshProviders, {
    reportFailure: false,
  });
  const [refreshing, setRefreshing] = useState(false);
  const refresh = async () => {
    setRefreshing(true);
    fleet.refresh();
    await Promise.all(
      hosts.map((host) =>
        refreshProviders({ environmentId: host.environmentId as never, input: {} }),
      ),
    );
    setRefreshing(false);
  };
  return { refreshing, refresh };
}

function AgentList({
  fleet,
  operations,
  agents,
  elsewhere,
  hasHosts,
  someHidden,
}: {
  readonly fleet: Fleet;
  readonly operations: FleetOperations;
  readonly agents: ReadonlyArray<WebAgent>;
  readonly elsewhere: (agent: WebAgent) => ReadonlyArray<AgentCell>;
  readonly hasHosts: boolean;
  readonly someHidden: boolean;
}) {
  const gt = useGT();
  const [showNotSetUp, setShowNotSetUp] = useState(false);
  const { setUp, notSetUp } = splitAgents(agents, elsewhere);
  const { refreshing, refresh } = useRefreshAgents(
    fleet,
    agents.flatMap((agent) => agent.hosts.map((host) => host.environment)),
  );
  if (!hasHosts) {
    return (
      <SettingsSection title={gt`No hosts connected`} hideTitle>
        <SettingsRow
          title={gt`No hosts connected`}
          description={gt`Agents run on your hosts. Connect a host to set them up.`}
          control={
            <Button size="sm" variant="outline" render={<Link to="/settings/connections" />}>
              <T>Open hosts</T>
            </Button>
          }
        />
      </SettingsSection>
    );
  }
  return (
    <>
      <FleetAttentionSection fleet={fleet} operations={operations} />
      <FleetChanges fleet={fleet} operations={operations} />
      {setUp.length > 0 ? (
        <SettingsSection
          id="agents"
          title={gt`Agents`}
          headerAction={
            <Button
              size="sm"
              variant="ghost-muted"
              disabled={refreshing}
              onClick={() => void refresh()}
            >
              {refreshing ? gt`Refreshing…` : gt`Refresh`}
            </Button>
          }
        >
          {setUp.map((agent) => (
            <AgentLinkRow
              key={agent.key}
              agent={agent}
              elsewhere={elsewhere(agent)}
              fleetHosts={fleet.view?.hosts.length}
              operations={operations}
            />
          ))}
        </SettingsSection>
      ) : null}
      {notSetUp.length > 0 ? (
        <SettingsSection id="agents-not-set-up" title={gt`Not set up`}>
          {showNotSetUp ? (
            notSetUp.map((agent) => (
              <AgentLinkRow
                key={agent.key}
                agent={agent}
                elsewhere={elsewhere(agent)}
                fleetHosts={fleet.view?.hosts.length}
                operations={operations}
              />
            ))
          ) : (
            <button
              type="button"
              className="flex w-full items-center gap-2 px-3 py-3 text-left text-sm text-muted-foreground hover:text-foreground sm:px-4"
              onClick={() => setShowNotSetUp(true)}
            >
              <T>Show agents that are not set up</T>
            </button>
          )}
        </SettingsSection>
      ) : null}
      {someHidden ? (
        <p className="px-3 text-xs text-muted-foreground sm:px-4">
          <T>Some hosts are left out: this app can view their agents but not change them.</T>
        </p>
      ) : null}
    </>
  );
}

function AgentLinkRow({
  agent,
  elsewhere,
  fleetHosts,
  operations,
}: {
  readonly agent: WebAgent;
  readonly elsewhere: ReadonlyArray<AgentCell>;
  /** How many hosts the fleet has, so an agent on some of them says "it's installed on". */
  readonly fleetHosts: number | undefined;
  readonly operations: FleetOperations;
}) {
  const messages = useMessages();
  const status = agentStatus(agent, elsewhere);
  const ids = new Set<string>([
    agent.driver,
    ...agent.hosts.flatMap((host) => [
      host.provider.instanceId,
      ...host.extras.map((extra) => extra.instanceId),
    ]),
  ]);
  const share = operations.operations.find(
    (entry) => entry.request.kind === "credential.propagate" && ids.has(entry.request.instanceId),
  );
  const client = useFleetClient();
  const operation = useFleetAtom(
    client === null || share === undefined
      ? NO_SHARE
      : operationModel(client, share.via, share.id).state,
  ).value;
  const phases =
    share === undefined || operation === null
      ? undefined
      : Object.values(operation.hosts).map((host) => ({ phase: host.phase }));
  const statusText = agentStatusTextAfterShare(status, fleetHosts, phases, messages);
  const shareShort =
    phases !== undefined &&
    phases.length > 0 &&
    phases.every((host) => host.phase !== "pending" && host.phase !== "running") &&
    phases.some((host) => host.phase !== "succeeded");
  const icon = (
    <ProviderInstanceIcon
      driverKind={agent.driver}
      displayName={agent.label}
      acpRegistryIconUrl={agent.iconUrl}
      iconClassName="size-5 shrink-0"
    />
  );
  // An agent no host has leaves nothing to do on its own screen.
  if (status.kind === "not-installed") {
    return (
      <div data-slot="settings-row" className="flex items-center gap-3 px-3 py-3 sm:px-4">
        {icon}
        <span className="grid min-w-0 flex-1 gap-0.5">
          <span className="truncate text-sm font-medium text-foreground">{agent.label}</span>
          <span className="text-xs text-muted-foreground">
            {statusText}
          </span>
        </span>
      </div>
    );
  }
  return (
    <Link
      to="/settings/providers"
      search={{ agent: agent.key }}
      data-slot="settings-row"
      className="flex items-center gap-3 px-3 py-3 outline-none hover:bg-accent/40 focus-visible:bg-accent/40 sm:px-4"
    >
      {icon}
      <span className="grid min-w-0 flex-1 gap-0.5">
        <span className="truncate text-sm font-medium text-foreground">{agent.label}</span>
        <span
          className={
            shareShort || status.kind === "partly-signed-in" || status.kind === "signed-out"
              ? "text-xs text-warning-foreground"
              : "text-xs text-muted-foreground"
          }
        >
          {statusText}
        </span>
      </span>
      <ChevronRightIcon className="size-4 shrink-0 text-muted-foreground" />
    </Link>
  );
}

/**
 * One agent, in a fixed order whatever its state: the Sign-in card, Hosts, Billing, the usage
 * switch, More accounts, more settings, and turning the agent off. Everything reads the hosts'
 * last known state; nothing waits on a check. The phone shows the same.
 */
function AgentDetail({
  agent,
  fleet,
  operations,
  startSignIn = false,
  section,
  methodId,
  signInEnvironmentId,
}: {
  readonly agent: WebAgent;
  readonly fleet: Fleet;
  readonly operations: FleetOperations;
  readonly startSignIn?: boolean;
  readonly section?: "billing" | undefined;
  readonly methodId?: string | undefined;
  readonly signInEnvironmentId?: EnvironmentId | undefined;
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
    ...(signInEnvironmentId !== undefined ? { environmentId: signInEnvironmentId } : {}),
  });
  const started = useRef(false);
  const startNamedSignIn = useEffectEvent(() => {
    started.current = true;
    void signIn.signIn();
  });
  const signInHost = signIn.signInHost;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Needs attention's Sign in names this sign-in; it starts once, when the page can run it
  useEffect(() => {
    if (!startSignIn || started.current || signInHost === undefined) return;
    startNamedSignIn();
  }, [startSignIn, signInHost]);
  const logout = useAtomCommand(serverEnvironment.logoutProviderAuth, { reportFailure: false });
  const { refreshing, refresh } = useRefreshAgents(
    fleet,
    agent.hosts.map((host) => host.environment),
  );
  const running = agent.hosts.filter(runsOn);
  const signedInHosts = running.filter((host) => host.provider.auth.status === "authenticated");
  const extraAccounts = agent.hosts.flatMap((host) =>
    host.extras
      .filter((extra) => !isApiKeyAuth(extra.auth.type))
      .map((provider) => ({ environment: host.environment, provider })),
  );
  const signOutEverywhere = () =>
    void ensureLocalApi()
      .dialogs.confirm(
        gt`Sign out of ${{ agent: agent.label }} everywhere? Running ${{ agent: agent.label }} threads stop on every host. History is kept.`,
        { variant: "destructive" },
      )
      .then((confirmed) => {
        if (!confirmed) return;
        void Promise.all(
          signedInHosts.map((host) =>
            logout({
              environmentId: host.environment.environmentId,
              input: { instanceId: host.provider.instanceId },
            }),
          ),
        ).then(() => fleet.refresh());
      });

  return (
    <>
      <div className="flex items-center gap-3 px-3 sm:px-4">
        <ProviderInstanceIcon
          driverKind={agent.driver}
          displayName={agent.label}
          acpRegistryIconUrl={agent.iconUrl}
          iconClassName="size-6 shrink-0"
        />
        <h1 className="min-w-0 flex-1 truncate text-lg font-semibold text-foreground">
          {agent.label}
        </h1>
        <Button
          size="sm"
          variant="ghost-muted"
          disabled={refreshing}
          onClick={() => void refresh()}
        >
          {refreshing ? gt`Refreshing…` : gt`Refresh`}
        </Button>
      </div>
      {running.length > 0 && (signIn.signsIn || signIn.source !== undefined) && !signIn.perHost ? (
        <AgentSignInCard
          agent={agent.label}
          instanceId={instanceId}
          signIn={signIn}
          onSignOutEverywhere={signOutEverywhere}
        />
      ) : running.length === 0 ? (
        <p className="px-3 text-sm text-muted-foreground sm:px-4">
          {agent.hosts.some((host) => host.provider.installed)
            ? gt`Turned off on all hosts.`
            : gt`Not installed on any host.`}
        </p>
      ) : null}
      <AgentHostsSection agent={agent} signIn={signIn} />
      <AgentBillingSection agent={agent} fleet={fleet} open={section === "billing"} />
      <AgentUsageSection agent={agent} />
      {extraAccounts.length > 0 ? (
        <SettingsSection id="agent-more-accounts" title={gt`More accounts`}>
          {extraAccounts.map(({ environment, provider }) => (
            <ProviderAuthenticationSection
              key={`${environment.environmentId}:${provider.instanceId}`}
              environmentId={environment.environmentId}
              environmentLabel={environment.label}
              instanceId={provider.instanceId}
              provider={provider}
              readOnly={false}
              title={gt`${{ account: provider.displayName ?? provider.instanceId }} on ${{ host: environment.label }}`}
              agentLabel={agent.label}
            />
          ))}
        </SettingsSection>
      ) : null}
      <MoreSettings agent={agent} />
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
  readonly agent: WebAgent;
  readonly signIn: AgentSignIn;
}) {
  const messages = useMessages();
  const version = fleetVersionOf(
    signIn.hosts.flatMap((host) =>
      host.version !== undefined && host.state !== "not-installed" ? [host.version] : [],
    ),
  );
  const connected = new Map<string, WebAgent["hosts"][number]>(
    agent.hosts.map((host) => [host.environment.environmentId, host]),
  );
  return (
    <SettingsSection
      id="agent-hosts"
      title={hostsHeaderText(
        agent.label,
        version,
        agent.hosts.flatMap((host) =>
          host.provider.versionAdvisory?.status === "behind_latest" &&
          host.provider.versionAdvisory.latestVersion
            ? [host.provider.versionAdvisory.latestVersion]
            : [],
        ),
        messages,
      )}
    >
      {signIn.hosts.map((row) => {
        const host = connected.get(row.environmentId);
        return signIn.perHost && host !== undefined && runsOn(host) ? (
          <ProviderAuthenticationSection
            key={`${row.environmentId}:${host.provider.instanceId}`}
            environmentId={host.environment.environmentId}
            environmentLabel={host.environment.label}
            instanceId={host.provider.instanceId}
            provider={host.provider}
            readOnly={false}
            title={row.name}
            agentLabel={agent.label}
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

export function hostRowText(
  row: Pick<AgentSignInHost, "state" | "version" | "observedAt">,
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
  readonly host: WebAgent["hosts"][number] | undefined;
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
  const state = hostRowText(row, fleetVersion, gt);
  // One line per host, every row alike: the name left, its state right, then the one thing
  // that fixes it here.
  const control =
    row.state === "share-failed" ? (
      <Button size="sm" variant="outline" onClick={onRetry}>
        {gt`Retry`}
      </Button>
    ) : row.state === "off" && instanceConfig !== undefined ? (
      <Button
        size="sm"
        variant="outline"
        disabled={pending}
        onClick={() => void save(withAgentEnabled(instanceConfig, true))}
      >
        <T>Turn on</T>
      </Button>
    ) : (others.length > 0 || configuredBinary) && instanceConfig !== undefined ? (
      // Other copies of the agent on this host: offered, never switched to on their own.
      <Menu>
        <MenuTrigger
          render={
            <Button
              type="button"
              size="icon-sm"
              variant="ghost-muted"
              disabled={pending}
              aria-label={gt`Other installs on ${{ host: row.name }}`}
            />
          }
        >
          <EllipsisIcon className="size-4" />
        </MenuTrigger>
        <MenuPopup align="end">
          {others.map((install) => (
            <MenuItem
              key={install.path}
              onClick={() =>
                void save({
                  ...instanceConfig,
                  config: {
                    ...(instanceConfig.config as Record<string, unknown> | undefined),
                    binaryPath: install.path,
                  },
                })
              }
            >
              {shownInstallTitle(install.label, install.version, unnamedInstall)}
            </MenuItem>
          ))}
          {configuredBinary ? (
            <MenuItem
              onClick={() => {
                const config = {
                  ...(instanceConfig.config as Record<string, unknown> | undefined),
                };
                delete config.binaryPath;
                void save({ ...instanceConfig, config });
              }}
            >
              {gt`Use the fleet's version`}
            </MenuItem>
          ) : null}
        </MenuPopup>
      </Menu>
    ) : undefined;
  return (
    <div data-slot="settings-row" className="flex min-h-10 items-center gap-3 px-3 py-1.5 sm:px-4">
      <span className="shrink-0 text-sm font-medium text-foreground">{row.name}</span>
      <span className="min-w-0 flex-1 truncate text-right text-sm text-muted-foreground">
        {picked !== null ? gt`${{ state }} · uses ${{ path: picked }}` : state}
      </span>
      {control}
    </div>
  );
}

/**
 * Billing, as an inventory: one line per way to pay, and Set up where a key is missing. It never
 * switches how the agent pays; that is chosen per chat in the model picker.
 */
function AgentBillingSection({
  agent,
  fleet,
  open,
}: {
  readonly agent: WebAgent;
  readonly fleet: Fleet;
  readonly open: boolean;
}) {
  const gt = useGT();
  const [settingUp, setSettingUp] = useState(open);
  // When the page opened, for "resets in 4d 14h".
  const [openedAt] = useState(() => Date.now());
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
  if (main === undefined || routes.length === 0) return null;
  return (
    <SettingsSection id="agent-billing" title={gt`Billing`}>
      {routes.map((route) => {
        const row = routeInventoryRow(
          {
            driver: agent.driver,
            route,
            hosts: route.hosts.length,
            ready: routeCoverage(route).ready.length,
            needsSetup: route.setup.state === "needs-setup",
            windows: route.windows,
            now: openedAt,
          },
          gt,
        );
        // The way to pay on the left, what is left on it on the right.
        return (
          <SettingsRow
            key={route.id}
            title={row.label}
            control={
              <span className="flex items-center gap-3">
                {row.value !== undefined ? (
                  <span className="whitespace-nowrap text-sm text-muted-foreground">
                    {row.value}
                  </span>
                ) : null}
                {row.setUp ? (
                  <Button size="sm" variant="outline" onClick={() => setSettingUp(true)}>
                    {gt({ context: "button, sets up a way to pay" })`Set up`}
                  </Button>
                ) : null}
              </span>
            }
          />
        );
      })}
      {settingUp ? (
        // The key is entered on the host the agent's sign-in runs on.
        <ProviderAuthenticationSection
          environmentId={main.environment.environmentId}
          environmentLabel={main.environment.label}
          instanceId={main.provider.instanceId}
          provider={main.provider}
          readOnly={false}
          title={main.environment.label}
          agentLabel={agent.label}
        />
      ) : null}
    </SettingsSection>
  );
}

/** The agent's one usage switch, saved to every host that has it. Absent for agents with no usage. */
function AgentUsageSection({ agent }: { readonly agent: WebAgent }) {
  const gt = useGT();
  const save = useSaveUsageAccess();
  const [saving, setSaving] = useState(false);
  const hosts = agent.hosts.filter(
    (host) =>
      host.provider.enabled &&
      Object.values(PROVIDER_PRESENTATION).some(
        (presentation) => presentation.driverKind === host.provider.driver,
      ),
  );
  if (hosts.length === 0) return null;
  const on = hosts.every((host) =>
    isUsageAccessOn(
      host.environment.serverConfig.settings.providerInstances[host.provider.instanceId]
        ?.usageAccess,
      fleetPrivateWeb,
    ),
  );
  const toggle = async (value: boolean) => {
    setSaving(true);
    await save(
      hosts.map((host) => ({
        target: {
          environmentId: host.environment.environmentId,
          instanceId: host.provider.instanceId,
          driver: host.provider.driver,
        },
        access: value ? ("allowed" as const) : ("denied" as const),
      })),
    );
    setSaving(false);
  };
  return (
    <SettingsSection id="agent-usage" title={gt({ context: "settings section title" })`Usage`}>
      <SettingsRow
        title={gt`Count ${{ agent: agent.label }} in Usage`}
        description={gt`Read from session history on your hosts.`}
        control={
          <Switch
            checked={on}
            disabled={saving}
            onCheckedChange={(checked) => void toggle(checked)}
            aria-label={gt`Show usage for ${{ agent: agent.label }}`}
          />
        }
      />
    </SettingsSection>
  );
}

/**
 * Models, accounts and the rest of an agent's settings live on each host. Collapsed: most people
 * never need them.
 */
function MoreSettings({ agent }: { readonly agent: WebAgent }) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  const hosts = agent.hosts.filter((host) =>
    isManagedDriverAllowed(host.environment.serverConfig.managedPolicy, agent.driver),
  );
  if (hosts.length === 0) return null;
  return (
    <SettingsSection id="agent-more-settings" title={gt`More settings`}>
      {open ? (
        hosts.map((host) => (
          <SettingsRow
            key={host.environment.environmentId}
            title={host.environment.label}
            description={gt`Models, extra accounts and advanced options for ${{ agent: agent.label }} on this host.`}
            control={
              <Button
                size="sm"
                variant="outline"
                render={
                  <Link
                    to="/settings/providers"
                    search={{
                      machine: host.environment.environmentId,
                      environmentId: host.environment.environmentId,
                      instanceId: host.provider.instanceId,
                    }}
                  />
                }
              >
                <T>Open</T>
              </Button>
            }
          />
        ))
      ) : (
        <button
          type="button"
          className="flex w-full items-center gap-2 px-3 py-3 text-left text-sm text-muted-foreground hover:text-foreground sm:px-4"
          onClick={() => setOpen(true)}
        >
          <T>Models, extra accounts and advanced options</T>
        </button>
      )}
    </SettingsSection>
  );
}

/** Turns the agent on or off on every host that has it, saving each host's own settings. */
function TurnAgentOnOrOff({ agent }: { readonly agent: WebAgent }) {
  const gt = useGT();
  const mutate = useAtomCommand(serverEnvironment.mutateProviderInstance, {
    reportFailure: false,
    reportDefect: false,
  });
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const installed = agent.hosts.filter((host) => host.provider.installed);
  const on = agent.hosts.some(runsOn);
  const hosts = on ? agent.hosts.filter(runsOn) : installed.length > 0 ? installed : agent.hosts;
  const name = agent.label;

  async function setEnabled(enabled: boolean) {
    setPending(true);
    setError(null);
    const results = await Promise.all(
      hosts.map((host) =>
        mutate({
          environmentId: host.environment.environmentId,
          input: {
            patch: {},
            providerInstanceMutation: {
              operation: "upsert",
              instanceId: host.provider.instanceId,
              instance: withAgentEnabled(
                host.environment.serverConfig.settings.providerInstances[
                  host.provider.instanceId
                ] ?? { driver: host.provider.driver },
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
      setError(
        (enabled
          ? gt`Could not turn on ${{ agent: name }}.`
          : gt`Could not turn off ${{ agent: name }}.`) +
          (cause instanceof Error ? ` ${thrownErrorMessage(cause, m) ?? cause.message}` : ""),
      );
    }
  }

  return (
    <SettingsSection id="agent-turn-off" title={on ? gt`Turn off` : gt`Turn on`} hideTitle>
      <SettingsRow
        title={on ? gt`Turn off ${{ agent: name }}` : gt`Turn on ${{ agent: name }}`}
        description={
          on
            ? gt`Running ${{ agent: name }} threads stop on every host. History is kept.`
            : gt`Turns ${{ agent: name }} on for every host that has it.`
        }
        status={
          error ? (
            <p role="alert" className="text-destructive">
              {error}
            </p>
          ) : undefined
        }
        control={
          <Button
            size="sm"
            variant={on ? "destructive-outline" : "outline"}
            disabled={pending}
            onClick={() => {
              if (!on) {
                void setEnabled(true);
                return;
              }
              void ensureLocalApi()
                .dialogs.confirm(
                  gt`Turn off ${{ agent: name }}? Running ${{ agent: name }} threads stop on every host. History is kept.`,
                  { variant: "destructive" },
                )
                .then((confirmed) => {
                  if (confirmed) void setEnabled(false);
                });
            }}
          >
            {on ? gt`Turn off` : gt`Turn on`}
          </Button>
        }
      />
    </SettingsSection>
  );
}
