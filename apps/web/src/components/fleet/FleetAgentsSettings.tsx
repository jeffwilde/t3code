import { useAtomValue } from "@effect/atom-react";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  agentStatus,
  canUpdateAgent,
  fleetAgents,
  runsOn,
  splitAgents,
  withAgentEnabled,
  type Agent,
  type AgentCell,
  type AgentHostTarget,
  type AgentStatus,
} from "@t3tools/client-runtime/fleet";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  AuthProvidersManageScope,
  isManagedDriverAllowed,
  isUsageAccessOn,
  type FleetOperation,
  type ServerConfig,
} from "@t3tools/contracts";
import { isApiKeyAuth } from "@t3tools/shared/subscriptionAccounts";
import { Link } from "@tanstack/react-router";
import { ChevronLeftIcon, ChevronRightIcon, EllipsisIcon } from "lucide-react";
import { part, plural, T, useGT } from "gt-react";
import { useState } from "react";

import { fleetPrivateWeb } from "../../fleetPrivate";
import { m } from "../../i18n/messages";
import { ensureLocalApi } from "../../localApi";
import { useEnvironmentProviders, useEnvironments } from "../../state/environments";
import { useEnvironmentQuery } from "../../state/query";
import { environmentServerConfigsAtom, serverEnvironment } from "../../state/server";
import { useEnvironmentsWithScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { ProviderInstanceIcon } from "../chat/ProviderInstanceIcon";
import { ProviderAuthenticationSection } from "../settings/ProviderAuthenticationSection";
import { RedactedSensitiveText } from "../settings/RedactedSensitiveText";
import { SettingsPageContainer, SettingsRow, SettingsSection } from "../settings/settingsLayout";
import { Alert, AlertDescription, AlertTitle } from "../ui/alert";
import { Button } from "../ui/button";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { Switch } from "../ui/switch";
import { useSaveUsageAccess } from "../usage/UsageAccessDialog";
import { PROVIDER_PRESENTATION } from "../usage/usageProviders";
import { FleetAttentionSection } from "./FleetAttention";
import { FleetChanges } from "./FleetChanges";
import { FleetClientContext } from "./fleetClient";
import { useAgentFleetSignIn } from "./useAgentFleetSignIn";
import { useFleet, type Fleet } from "./useFleet";
import { useFleetOperations, type FleetOperations } from "./useFleetOperations";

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
export function FleetAgentsSettings({ agentKey }: { readonly agentKey?: string | undefined }) {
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
              <AgentDetail key={agent.key} agent={agent} fleet={fleet} operations={operations} />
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
            <AgentLinkRow key={agent.key} agent={agent} elsewhere={elsewhere(agent)} />
          ))}
        </SettingsSection>
      ) : null}
      {notSetUp.length > 0 ? (
        <SettingsSection id="agents-not-set-up" title={gt`Not set up`}>
          {showNotSetUp ? (
            notSetUp.map((agent) => (
              <AgentLinkRow key={agent.key} agent={agent} elsewhere={elsewhere(agent)} />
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
          <T>
            Some hosts are not listed: this session can view their agents but can't change them.
          </T>
        </p>
      ) : null}
    </>
  );
}

function AgentLinkRow({
  agent,
  elsewhere,
}: {
  readonly agent: WebAgent;
  readonly elsewhere: ReadonlyArray<AgentCell>;
}) {
  const gt = useGT();
  const status = agentStatus(agent, elsewhere);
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
          <span className="text-xs text-muted-foreground">{agentStatusLabel(status, gt)}</span>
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
            status.kind === "partly-signed-in" || status.kind === "signed-out"
              ? "text-xs text-warning-foreground"
              : "text-xs text-muted-foreground"
          }
        >
          {agentStatusLabel(status, gt)}
        </span>
      </span>
      <ChevronRightIcon className="size-4 shrink-0 text-muted-foreground" />
    </Link>
  );
}

/** An agent row's one status line. */
export function agentStatusLabel(status: AgentStatus, gt: ReturnType<typeof useGT>): string {
  switch (status.kind) {
    case "signed-in":
      return gt`Signed in · ${plural(
        { count: status.hosts },
        { "=1": "1 host", other: part`${{ count: status.hosts }} hosts` },
      )}`;
    case "partly-signed-in":
      return gt`Signed in on ${{ signedIn: status.signedIn }} of ${{ count: status.hosts }} hosts`;
    case "signed-out":
      return gt`Not signed in`;
    case "api-key":
      return gt`Using an API key · ${plural(
        { count: status.hosts },
        { "=1": "1 host", other: part`${{ count: status.hosts }} hosts` },
      )}`;
    case "off":
      return gt`Turned off`;
    case "not-installed":
      return gt`Not installed on any host`;
  }
}

/**
 * One agent: one sign-in for every host where the fleet shares it, each host's state, any API
 * key, the usage switch, Claude's extra accounts, and turning the agent on or off.
 */
function AgentDetail({
  agent,
  fleet,
  operations,
}: {
  readonly agent: WebAgent;
  readonly fleet: Fleet;
  readonly operations: FleetOperations;
}) {
  const gt = useGT();
  const fleetSignIn = useAgentFleetSignIn({
    fleet,
    operations,
    agentKey: agent.key,
    instanceId: agent.hosts[0]?.provider.instanceId,
  });
  const logout = useAtomCommand(serverEnvironment.logoutProviderAuth, { reportFailure: false });
  const last = operations.operations[0];
  const lastOperation = useEnvironmentQuery(
    last === undefined
      ? null
      : serverEnvironment.fleetOperationState({
          environmentId: last.via,
          input: { operationId: last.id },
        }),
  ).data as FleetOperation | null | undefined;
  const { refreshing, refresh } = useRefreshAgents(
    fleet,
    agent.hosts.map((host) => host.environment),
  );
  const running = agent.hosts.filter(runsOn);
  const signedInHosts = running.filter((host) => host.provider.auth.status === "authenticated");
  const ready = fleetSignIn?.status === "ready" ? fleetSignIn : undefined;
  const shared = ready?.plan.kind === "shared" ? ready.plan : undefined;
  // A shared sign-in reaches every fleet host that runs the agent, including hosts this app is
  // not connected to; the plan counts those from their records.
  const count = shared !== undefined ? ready!.hosts : running.length;
  const signedIn = shared !== undefined ? ready!.signedIn : signedInHosts.length;
  const signInHost = running.find(
    (host) => host.environment.environmentId === (ready?.signInHost ?? fleet.coordinator),
  );
  const signInHostSignedIn =
    shared !== undefined
      ? ready!.signInHostSignedIn
      : signInHost?.provider.auth.status === "authenticated";
  const remaining = count - signedIn;
  // Fleet hosts that run the agent but that this app does not follow: shown from their records.
  const connected = new Set<string>(agent.hosts.map((host) => host.environment.environmentId));
  const recordOnly =
    fleet.view?.agents
      .find((entry) => entry.key === agent.key)
      ?.hosts.filter(
        (cell) =>
          !connected.has(cell.environmentId) &&
          cell.provider?.installed === true &&
          cell.provider.enabled,
      ) ?? [];
  const names = new Map<string, string>(
    (fleet.view?.hosts ?? []).map(({ member }) => [member.environmentId, member.name]),
  );
  const signsIn = running.some(
    (host) =>
      host.provider.setup?.canAuthenticate === true || host.provider.driver === "acpRegistry",
  );
  // Each host signs in on its own only where the last share did not reach it.
  const shareMissed = new Set<string>(
    lastOperation?.kind === "credential.propagate" && lastOperation.phase !== "running"
      ? Object.entries(lastOperation.hosts)
          .filter(([, host]) => host.phase !== "succeeded")
          .map(([environmentId]) => environmentId)
      : [],
  );
  const email = signInHost?.provider.auth.email?.trim();
  const apiKeys = agent.hosts.flatMap((host) =>
    host.extras
      .filter((extra) => isApiKeyAuth(extra.auth.type))
      .map((provider) => ({ environment: host.environment, provider })),
  );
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
  // Without an answer from the hosts, each host signs in on its own.
  const perHost =
    fleetSignIn === null || fleetSignIn.status === "error" || ready?.plan.kind === "per-host";
  const sharing =
    ready?.sharePending === true ||
    (lastOperation?.kind === "credential.propagate" && lastOperation.phase === "running");
  const sentence =
    fleetSignIn?.status === "checking"
      ? gt`Checking sign-in…`
      : fleetSignIn?.status === "error"
        ? gt`Could not check your hosts.`
        : !signsIn
          ? gt`This agent has no sign-in to run from this app.`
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
      {ready?.failure ? (
        <Alert variant="error" role="alert">
          <AlertTitle>{ready.failure.title}</AlertTitle>
          <AlertDescription>{ready.failure.detail}</AlertDescription>
        </Alert>
      ) : null}
      <FleetChanges fleet={fleet} operations={operations} agentLabel={agent.label} />
      {running.length > 0 ? (
        <SettingsSection id="agent-sign-in" title={gt`Sign-in`}>
          <SettingsRow
            title={
              shared !== undefined && signInHostSignedIn ? (
                email ? (
                  <T>
                    Signed in as{" "}
                    <RedactedSensitiveText
                      key={email}
                      value={email}
                      ariaLabel={gt`Show or hide the account email`}
                      revealTooltip={gt`Click to show the email`}
                      hideTooltip={gt`Click to hide the email`}
                      className="max-w-full truncate"
                    />
                  </T>
                ) : (
                  gt`Signed in`
                )
              ) : (
                sentence
              )
            }
            // Signed in, the account is the title and the sentence says where it reaches.
            description={shared !== undefined && signInHostSignedIn ? sentence : undefined}
            control={
              <div className="flex flex-wrap items-center gap-1.5">
                {fleetSignIn?.status === "error" ? (
                  <Button size="sm" variant="outline" onClick={fleetSignIn.retry}>
                    <T>Try again</T>
                  </Button>
                ) : null}
                {shared !== undefined && ready !== undefined && !signInHostSignedIn ? (
                  ready.signingIn ? (
                    <Button size="sm" variant="ghost-muted" onClick={ready.cancel}>
                      <T>Cancel sign-in</T>
                    </Button>
                  ) : (
                    <Button size="sm" disabled={sharing} onClick={() => void ready.signIn()}>
                      {gt`Sign in to ${{ agent: agent.label }}`}
                    </Button>
                  )
                ) : null}
                {shared !== undefined &&
                ready !== undefined &&
                signInHostSignedIn &&
                remaining > 0 ? (
                  <Button size="sm" disabled={sharing} onClick={ready.shareNow}>
                    {sharing
                      ? gt`Sharing…`
                      : gt`Share with the other ${plural(
                          { remaining },
                          { "=1": "host", other: part`${{ remaining }} hosts` },
                        )}`}
                  </Button>
                ) : null}
                {shared !== undefined && ready !== undefined && signInHostSignedIn ? (
                  <Menu>
                    <MenuTrigger
                      render={
                        <Button
                          type="button"
                          size="icon-sm"
                          variant="ghost-muted"
                          aria-label={gt`${{ agent: agent.label }} account options`}
                        />
                      }
                    >
                      <EllipsisIcon className="size-4" />
                    </MenuTrigger>
                    <MenuPopup align="end">
                      <MenuItem onClick={() => void ready.signIn()}>
                        <T>Change account</T>
                      </MenuItem>
                      <MenuItem variant="destructive" onClick={signOutEverywhere}>
                        <T>Sign out everywhere</T>
                      </MenuItem>
                    </MenuPopup>
                  </Menu>
                ) : null}
              </div>
            }
          />
          {shared !== undefined && signInHost !== undefined ? (
            // The steps of the sign-in the button above started, on its host.
            <ProviderAuthenticationSection
              environmentId={signInHost.environment.environmentId}
              environmentLabel={signInHost.environment.label}
              instanceId={signInHost.provider.instanceId}
              provider={signInHost.provider}
              readOnly={false}
              title={gt`Finish signing in`}
              agentLabel={agent.label}
              stepsOnly
            />
          ) : null}
        </SettingsSection>
      ) : (
        <p className="px-3 text-sm text-muted-foreground sm:px-4">
          {agent.hosts.some((host) => host.provider.installed)
            ? gt`Turned off on all hosts.`
            : gt`Not installed on any host.`}
        </p>
      )}
      <SettingsSection id="agent-hosts" title={gt`Hosts`}>
        {agent.hosts.map((host) =>
          runsOn(host) &&
          signsIn &&
          (perHost || shareMissed.has(host.environment.environmentId)) &&
          fleetSignIn?.status !== "checking" ? (
            <ProviderAuthenticationSection
              key={`${host.environment.environmentId}:${host.provider.instanceId}`}
              environmentId={host.environment.environmentId}
              environmentLabel={host.environment.label}
              instanceId={host.provider.instanceId}
              provider={host.provider}
              readOnly={false}
              title={host.environment.label}
              agentLabel={agent.label}
            />
          ) : (
            <AgentHostRow key={host.environment.environmentId} host={host} />
          ),
        )}
        {recordOnly.map((cell) => (
          <SettingsRow
            key={cell.environmentId}
            title={names.get(cell.environmentId) ?? cell.environmentId}
            description={
              cell.provider?.auth.status === "authenticated"
                ? gt`Signed in · Not connected to this app`
                : gt`Needs sign-in · Not connected to this app`
            }
          />
        ))}
      </SettingsSection>
      {apiKeys.length > 0 ? (
        <SettingsSection id="agent-api-key" title={gt`API key`}>
          {apiKeys.map(({ environment, provider }) => (
            <ProviderAuthenticationSection
              key={`${environment.environmentId}:${provider.instanceId}`}
              environmentId={environment.environmentId}
              environmentLabel={environment.label}
              instanceId={provider.instanceId}
              provider={provider}
              readOnly={false}
              title={environment.label}
              agentLabel={agent.label}
            />
          ))}
        </SettingsSection>
      ) : null}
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

/** One host's copy of the agent: its state, and the one thing that would fix it here. */
function AgentHostRow({ host }: { readonly host: WebAgent["hosts"][number] }) {
  const gt = useGT();
  const mutate = useAtomCommand(serverEnvironment.mutateProviderInstance, { reportFailure: false });
  const updateProvider = useAtomCommand(serverEnvironment.updateProvider, { reportFailure: false });
  const [pending, setPending] = useState(false);
  const { provider } = host;
  // Sign-in state first; an available update follows it.
  const signIn = !provider.installed
    ? gt`Not installed`
    : !provider.enabled
      ? gt`Turned off`
      : provider.auth.status === "authenticated"
        ? gt`Signed in`
        : gt`Needs sign-in`;
  const state =
    provider.enabled && canUpdateAgent(provider)
      ? gt`${{ state: signIn }} · Update available`
      : signIn;
  const version = provider.installedVersion ?? provider.version;
  const act = async (run: () => Promise<unknown>) => {
    setPending(true);
    await run();
    setPending(false);
  };
  return (
    <SettingsRow
      title={host.environment.label}
      description={version ? gt`${{ state }} · ${{ version }}` : state}
      control={
        provider.installed && !provider.enabled ? (
          <Button
            size="sm"
            variant="outline"
            disabled={pending}
            onClick={() =>
              void act(() =>
                mutate({
                  environmentId: host.environment.environmentId,
                  input: {
                    patch: {},
                    providerInstanceMutation: {
                      operation: "upsert",
                      instanceId: provider.instanceId,
                      instance: withAgentEnabled(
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
          >
            <T>Turn on</T>
          </Button>
        ) : provider.enabled && canUpdateAgent(provider) ? (
          <Button
            size="sm"
            variant="outline"
            disabled={pending}
            onClick={() =>
              void act(() =>
                updateProvider({
                  environmentId: host.environment.environmentId,
                  input: { provider: provider.driver, instanceId: provider.instanceId },
                }),
              )
            }
          >
            {gt({ context: "button, updates an agent on one host" })`Update`}
          </Button>
        ) : undefined
      }
    />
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
        title={gt`Show usage for this agent`}
        description={gt`RoboCode reads this agent's session history on your hosts to chart tokens and cost.`}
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
