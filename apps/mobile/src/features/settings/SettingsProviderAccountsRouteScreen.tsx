import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import { T, useGT, useMessages, Var } from "gt-react-native";
import { useNavigation } from "@react-navigation/native";
import * as Dialog from "../../components/ui/Dialog";
import { recordSignInPhase } from "../observability/roboDiagnostics";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
  type AtomCommandResult,
} from "@t3tools/client-runtime/state/runtime";
import {
  AuthProvidersManageScope,
  type ProviderAuthResponse,
  type ServerProvider,
} from "@t3tools/contracts";
import type { TerminalOutputState } from "@t3tools/client-runtime/state/terminal";
import { useAtomValue } from "@effect/atom-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { Pressable, TextInput, useWindowDimensions, View } from "react-native";
import { tryOpenExternalUrl } from "../../lib/openExternalUrl";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { m } from "../../i18n/messages";
import { copyTextWithHaptic } from "../../lib/copyTextWithHaptic";

import type { MenuAction } from "@react-native-menu/menu";

import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { AppText as Text } from "../../components/ui/AppText";
import { ControlPill } from "../../components/ui/ControlPill";
import { Menu } from "../../components/ui/Menu";
import { RefreshControl } from "../../components/ui/RefreshControl";
import { ScreenScrollView } from "../../components/ui/ScreenScrollView";
import { environmentPresentations } from "../../state/presentation";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentsWithScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { ListActionRow as SettingsActionRow } from "../../components/ui/ListActionRow";
import { useSettingsEnvironmentMenu } from "./components/SettingsEnvironmentFilterHeader";
import { SettingsScreen } from "./components/SettingsScreen";
import { SettingsSection } from "./components/SettingsSection";
import { ProviderIcon } from "../../components/ProviderIcon";
import { agentStatus, fleetAgents, splitAgents, type Agent } from "./agents";
import { CLAUDE_DRIVER } from "./claude-accounts";
import { FleetAttentionSection } from "./FleetAttentionSection";
import { FleetOperationCard, useFleetOperationStarter } from "./FleetOperations";
import { useFleetShares } from "./fleetShares";
import { useFleet } from "../connection/useFleetView";
import { agentStatusTextAfterShare } from "@t3tools/client-runtime/fleet";
import { useSettingsEnvironmentFilter, type SettingsTarget } from "./settings-environment-filter";
import { SubscriptionSignInSheet } from "./SubscriptionSignInSheet";
import { openSignInPageWhenReady, takeSignInPageAutoOpen } from "./signInPageAutoOpen";
import {
  methodsCarryHints,
  PHONE_INTERACTION_KINDS,
  phoneSignInMethods,
} from "./providerSignInMethods";
import { RepairActions } from "../connection/RepairActions";
import { isFleetBuild } from "../connection/fleetBuild";
import { TerminalSurface } from "../terminal/NativeTerminalSurface";
import { hasNativeTerminalSurface } from "../terminal/nativeTerminalModule";
import {
  claudeSignInMethodId,
  CODEX_DEVICE_CODE_METHOD_ID,
  codexSignInMethodId,
  isApiKeyAuth,
  MISTRAL_VIBE_METHOD_ID,
  mistralSignInMethodId,
  subscriptionSignInStep,
} from "@t3tools/shared/subscriptionAccounts";

/** Settings > Agents: what needs attention, then one row per agent, then the ones not set up. */
export function SettingsProviderAccountsRouteScreen() {
  const gt = useGT();
  const navigation = useNavigation();
  const environmentMenu = useSettingsEnvironmentMenu();
  const filter = useSettingsEnvironmentFilter();
  // Fleet builds show every host's agents; the host filter is for upstream's many environments.
  const selectedTargets = isFleetBuild() ? filter.availableTargets : filter.selectedTargets;
  const permittedEnvironments = useEnvironmentsWithScope(selectedTargets, AuthProvidersManageScope);
  const providersByEnvironment = useAtomValue(environmentPresentations.providersByEnvironmentAtom);
  const insets = useSafeAreaInsets();
  const fleet = useFleet();
  const operations = useFleetOperationStarter(fleet.coordinator);
  const [showNotSetUp, setShowNotSetUp] = useState(false);
  const refreshProviders = useAtomCommand(serverEnvironment.refreshProviders, {
    reportFailure: false,
  });
  const [refreshing, setRefreshing] = useState(false);
  const refresh = async () => {
    setRefreshing(true);
    fleet.refresh();
    await Promise.all(
      selectedTargets.map((environment) =>
        refreshProviders({ environmentId: environment.environmentId, input: {} }),
      ),
    );
    setRefreshing(false);
  };
  // Hosts this phone does not follow still count, from their records, so this list, its badge and
  // Needs attention count the same hosts.
  const elsewhere = (agent: Agent) => {
    const connected = new Set(agent.hosts.map((host) => host.environment.environmentId as string));
    return (
      fleet.view?.model.agents
        .find((entry) => entry.key === agent.key)
        ?.hosts.flatMap((cell) =>
          cell.provider !== undefined && !connected.has(cell.environmentId) ? [cell.provider] : [],
        ) ?? []
    );
  };
  const { setUp, notSetUp } = splitAgents(
    fleetAgents(
      selectedTargets.filter((environment) => permittedEnvironments.has(environment.environmentId)),
      providersByEnvironment,
    ),
    elsewhere,
  );
  const row = (agent: Agent) => (
    <AgentListRow
      key={agent.key}
      agent={agent}
      fleetHosts={fleet.view?.model.hosts.length}
      cells={elsewhere(agent)}
      onPress={() => navigation.navigate("SettingsAgentDetail", { agentKey: agent.key })}
    />
  );
  return (
    <SettingsScreen title={gt`Agents`} menus={isFleetBuild() ? [] : [environmentMenu]}>
      <ScreenScrollView
        className="flex-1"
        contentInsetAdjustmentBehavior="automatic"
        contentContainerClassName="gap-6 px-5 pt-4"
        contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 18) + 18 }}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => void refresh()} />}
      >
        {selectedTargets.length === 0 ? (
          <View className="gap-2">
            <Text className="text-base text-foreground">{gt`No hosts connected`}</Text>
            <Text className="text-sm text-foreground-muted">
              {gt`Agents run on your hosts. Connect a host to set them up.`}
            </Text>
            <SettingsActionRow
              icon="server.rack"
              label={gt`Open hosts`}
              onPress={() => navigation.navigate("SettingsEnvironments")}
            />
          </View>
        ) : (
          <>
            <FleetAttentionSection fleet={fleet} operations={operations} />
            {fleet.coordinator !== null
              ? operations.operationIds.map((operationId) => (
                  <FleetOperationCard
                    key={operationId}
                    coordinator={operations.coordinatorOf(operationId) ?? fleet.coordinator!}
                    operationId={operationId}
                    members={fleet.view?.model.hosts.map((host) => host.member) ?? []}
                    operations={operations}
                    onSettled={fleet.refresh}
                  />
                ))
              : null}
            {setUp.length > 0 ? (
              <SettingsSection title={gt`Agents`}>{setUp.map(row)}</SettingsSection>
            ) : null}
            {notSetUp.length > 0 ? (
              <SettingsSection title={gt`Not set up`}>
                {showNotSetUp ? (
                  notSetUp.map(row)
                ) : (
                  <SettingsActionRow
                    icon="chevron.down"
                    label={gt`Show agents that are not set up`}
                    onPress={() => setShowNotSetUp(true)}
                  />
                )}
              </SettingsSection>
            ) : null}
            {selectedTargets.some(
              (environment) => !permittedEnvironments.has(environment.environmentId),
            ) ? (
              <Text className="px-2 text-sm text-foreground-muted">
                {gt`Some hosts are not listed: this session can view their agents but can't change them.`}
              </Text>
            ) : null}
          </>
        )}
      </ScreenScrollView>
    </SettingsScreen>
  );
}

function agentInstanceIds(agent: Agent): ReadonlySet<string> {
  const ids = new Set<string>([agent.driver]);
  for (const host of agent.hosts) {
    ids.add(host.provider.instanceId);
    for (const extra of host.extras) ids.add(extra.instanceId);
  }
  return ids;
}

/** The list row uses the share's result when that share has settled short of every host. */
function AgentListRow({
  agent,
  fleetHosts,
  cells,
  onPress,
}: {
  readonly agent: Agent;
  readonly fleetHosts: number | undefined;
  readonly cells: Parameters<typeof agentStatus>[1];
  readonly onPress: () => void;
}) {
  const messages = useMessages();
  const ids = agentInstanceIds(agent);
  const share = useFleetShares().find((entry) => ids.has(entry.instanceId));
  const operation = useEnvironmentQuery(
    share === undefined
      ? null
      : serverEnvironment.fleetOperationState({
          environmentId: share.via,
          input: { operationId: share.operationId },
        }),
  ).data;
  const phases =
    operation === null || operation === undefined
      ? undefined
      : Object.values(operation.hosts).map((host) => ({ phase: host.phase }));
  return (
    <SettingsActionRow
      leading={<ProviderIcon provider={agent.driver} iconUrl={agent.iconUrl} size={20} />}
      label={agent.label}
      description={agentStatusTextAfterShare(
        agentStatus(agent, cells),
        fleetHosts,
        phases,
        messages,
      )}
      onPress={onPress}
    />
  );
}

/** Static host-prompt text. Keystrokes stay out of this snapshot and go straight to the host. */
function hostPromptOutput(output: string): TerminalOutputState {
  const retainedBytes = new TextEncoder().encode(output).byteLength;
  return {
    generation: 1,
    chunks:
      output.length === 0 ? [] : [{ startOffset: 0, data: output, byteLength: retainedBytes }],
    retainedBytes,
    resetVersion: 0,
    nextOffset: output.length,
    sequenceState: 0,
    textStartOffset: 0,
  };
}

function HostPromptTerminal({
  terminalKey,
  output,
  disabled,
  onInput,
}: {
  readonly terminalKey: string;
  readonly output: string;
  readonly disabled: boolean;
  readonly onInput: (data: string) => void;
}) {
  const terminalOutput = useMemo(() => hostPromptOutput(output), [output]);
  return (
    <View className="h-60 overflow-hidden rounded-lg border border-border-subtle">
      <TerminalSurface
        terminalKey={terminalKey}
        buffer={output}
        output={terminalOutput}
        isRunning={!disabled}
        readOnly={disabled}
        autoFocus={!disabled}
        onInput={onInput}
        onPaste={onInput}
        onResize={() => {}}
      />
    </View>
  );
}

export function ProviderAccount({
  environment,
  provider,
  divider,
  hostLabel,
  label,
  sharedMethodId,
  onSignInStarted,
  hideSignIn = false,
  stepsOnly = false,
  showsSteps,
  submitLabel,
}: {
  readonly environment: SettingsTarget;
  readonly provider: ServerProvider;
  readonly divider: boolean;
  readonly hostLabel?: string;
  /** What the row is called, when not the agent's name: its host, inside an agent's screen. */
  readonly label?: string;
  /** The fleet shares this method's sign-in from this host: a plain "Sign in" starts it. */
  readonly sharedMethodId?: string;
  /** Called once a sign-in with `sharedMethodId` has started here. */
  readonly onSignInStarted?: (flowId: string | null) => void;
  /** Another host's sign-in will be shared here, so this row offers none of its own. */
  readonly hideSignIn?: boolean;
  /** Only the steps of a running sign-in, under a button that started it elsewhere. */
  readonly stepsOnly?: boolean;
  /** With `stepsOnly`: whether this place shows the running step, by its interaction id. */
  readonly showsSteps?: (interactionId: string | undefined) => boolean;
  /** A route's key form: its button's words, and no "not a subscription account" note. */
  readonly submitLabel?: string;
}) {
  const gt = useGT();
  const environmentId = environment.environmentId;
  const instanceId = provider.instanceId;
  const target = { environmentId, input: { instanceId } };
  // A host answers sign-in questions only for an agent it can sign in; never ask for the rest.
  const signsIn = provider.setup?.canAuthenticate === true || provider.driver === "acpRegistry";
  const auth = useEnvironmentQuery(signsIn ? serverEnvironment.providerAuthState(target) : null);
  const options = { reportFailure: false, reportDefect: false };
  const start = useAtomCommand(serverEnvironment.startProviderAuth, options);
  const respond = useAtomCommand(serverEnvironment.respondProviderAuth, options);
  const complete = useAtomCommand(serverEnvironment.completeProviderAuth, options);
  const cancel = useAtomCommand(serverEnvironment.cancelProviderAuth, options);
  const logout = useAtomCommand(serverEnvironment.logoutProviderAuth, options);
  const removeMethod = useAtomCommand(serverEnvironment.removeProviderAuthMethod, options);
  const canRemoveMethod = useAtomValue(
    serverEnvironment.removeProviderAuthMethod.permissionAtom(environmentId),
  );
  // Matches ListRowLayout: large text stacks the action below instead of squeezing the status.
  const stacked = useWindowDimensions().fontScale >= 1.5;
  const [pending, setPending] = useState(false);
  const pendingRef = useRef(false);
  const terminalQueue = useRef<string[]>([]);
  const terminalSending = useRef(false);
  const terminalAttempt = useRef("");
  const [error, setError] = useState<string | null>(null);
  const [draft, setDraft] = useState({ id: "", values: {} as Record<string, string> });
  const state = auth.data;
  const interaction = state?.interaction;
  const authPhase = state?.phase;
  const authFlowId = state?.flowId ?? null;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- each step the host's sign-in takes is sent on to Robo Shared Diagnostics
  useEffect(() => {
    if (authPhase === undefined) return;
    recordSignInPhase({ environmentId, instanceId, phase: authPhase, flowId: authFlowId });
  }, [environmentId, instanceId, authPhase, authFlowId]);
  const draftId = `${state?.flowId ?? ""}:${interaction?.id ?? ""}`;
  const values = draft.id === draftId ? draft.values : {};
  const active =
    state?.phase === "starting" || state?.phase === "waiting" || state?.phase === "verifying";
  const signedIn =
    provider.auth.status === "authenticated" ||
    (provider.auth.status === "unknown" && state?.phase === "succeeded");
  const isDiscovering =
    provider.driver === "acpRegistry" &&
    !active &&
    !signedIn &&
    !auth.error &&
    state?.methods === undefined;
  const needsExternalSetup =
    !active &&
    !signedIn &&
    (provider.setup?.canAuthenticate === false ||
      (provider.driver === "acpRegistry" && state?.methods?.length === 0));
  const url =
    interaction?.type === "browser" ||
    interaction?.type === "deviceCode" ||
    interaction?.type === "code"
      ? interaction.url
      : state?.authorizationUrl;
  const signIn = subscriptionSignInStep({
    driver: provider.driver,
    phase: state?.phase ?? null,
    message: state?.message ?? null,
    authorizationUrl: state?.authorizationUrl ?? null,
    interaction:
      interaction?.type === "browser"
        ? {
            type: "browser",
            url: interaction.url,
            ...(interaction.acceptsCallback !== undefined
              ? { acceptsCallback: interaction.acceptsCallback }
              : {}),
          }
        : interaction?.type === "deviceCode"
          ? { type: "deviceCode", url: interaction.url, userCode: interaction.userCode }
          : interaction?.type === "terminal"
            ? { type: "terminal", output: interaction.output }
            : interaction?.type === "credentials"
              ? { type: "credentials" }
              : null,
  });
  const loopback = signIn.step === "browser" && signIn.capture === "loopback";
  const disabled = pending || auth.error !== null || isDiscovering;
  function openSignInPage(page: string) {
    void (async () => {
      if (
        interaction?.type === "browser" &&
        interaction.requiresConsent &&
        !(await send({ type: "browser", action: "accept" }))
      )
        return;
      if (!(await tryOpenExternalUrl(page, "provider-auth")))
        setError(gt`Could not open the sign-in page.`);
    })().catch(() => setError(gt`Could not open the sign-in page.`));
  }
  // A code to copy or type comes first, so only a plain sign-in page opens by itself.
  const autoOpenUrl =
    url && !loopback && interaction?.type !== "deviceCode" && interaction?.type !== "code"
      ? url
      : null;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- opens the browser once the host returns the page of a sign-in this phone started
  useEffect(() => {
    if (autoOpenUrl !== null && takeSignInPageAutoOpen(state?.flowId)) openSignInPage(autoOpenUrl);
  }, [autoOpenUrl, state?.flowId, openSignInPage]);
  async function run(command: () => Promise<AtomCommandResult<unknown, unknown>>) {
    if (pendingRef.current) return false;
    pendingRef.current = true;
    setPending(true);
    setError(null);
    const result = await command();
    pendingRef.current = false;
    setPending(false);
    if (result._tag === "Success") return true;
    if (!isAtomCommandInterrupted(result)) {
      const failure = squashAtomCommandFailure(result);
      setError(
        failure instanceof Error
          ? (errorDisplayMessage(failure, m) ?? failure.message)
          : gt`Could not update provider sign-in.`,
      );
    }
    return false;
  }
  function send(response: ProviderAuthResponse) {
    if (!state?.flowId || !interaction) return Promise.resolve(false);
    return run(() =>
      respond({
        environmentId,
        input: { instanceId, flowId: state.flowId!, interactionId: interaction.id, response },
      }),
    );
  }
  function drainTerminalQueue() {
    if (terminalSending.current || !state?.flowId || interaction?.type !== "terminal") return;
    if (terminalAttempt.current !== interaction.id) {
      terminalQueue.current = [];
      return;
    }
    terminalSending.current = true;
    const flowId = state.flowId;
    const interactionId = interaction.id;
    void (async () => {
      try {
        while (terminalQueue.current.length > 0) {
          const chunk = terminalQueue.current.shift();
          if (!chunk) break;
          const result = await respond({
            environmentId,
            input: {
              instanceId,
              flowId,
              interactionId,
              response: { type: "terminal", data: chunk },
            },
          });
          if (result._tag !== "Success") {
            terminalQueue.current = [];
            if (!isAtomCommandInterrupted(result)) {
              setError(gt`The host prompt is no longer available.`);
            }
            break;
          }
        }
      } finally {
        terminalSending.current = false;
        if (terminalQueue.current.length > 0) drainTerminalQueue();
      }
    })();
  }
  function sendTerminalKey(data: string) {
    if (!state?.flowId || interaction?.type !== "terminal" || data.length === 0) return;
    // Keys typed for an earlier prompt never reach a new one.
    if (terminalAttempt.current !== interaction.id) {
      terminalAttempt.current = interaction.id;
      terminalQueue.current = [];
    }
    for (let offset = 0; offset < data.length; offset += 4_096) {
      terminalQueue.current.push(data.slice(offset, offset + 4_096));
    }
    drainTerminalQueue();
  }
  function field(name: string, label: string, secret: boolean) {
    return (
      <TextInput
        accessibilityLabel={label}
        className="rounded-lg border border-border-subtle px-3 py-2 text-base text-foreground"
        placeholderTextColorClassName="accent-foreground-muted"
        placeholder={label}
        secureTextEntry={secret}
        autoCapitalize="none"
        autoCorrect={false}
        editable={!disabled}
        maxLength={secret && interaction?.type === "terminal" ? 4_095 : 16_384}
        value={values[name] ?? ""}
        onChangeText={(value) => setDraft({ id: draftId, values: { ...values, [name]: value } })}
      />
    );
  }
  const name = provider.displayName ?? provider.driver;
  const email = signedIn && !active && provider.enabled ? provider.auth.email?.trim() : undefined;
  const methods = state?.methods ?? [];
  // Only a key sign-in makes Mistral an API key; an off or unknown instance is the Vibe agent.
  const mistralVibe = provider.driver === "mistral" && !isApiKeyAuth(provider.auth.type);
  // A host that describes its methods decides what the phone offers; older hosts keep the
  // per-provider choices below.
  const hinted = state?.methods !== undefined && methodsCarryHints(methods);
  const mistralApiKey = !hinted && provider.driver === "mistral" && !mistralVibe;
  const visibleMethods = hinted
    ? phoneSignInMethods(methods)
    : provider.driver === "codex"
      ? methods.filter((method) => method.id === CODEX_DEVICE_CODE_METHOD_ID)
      : mistralVibe
        ? methods.filter((method) => method.id === MISTRAL_VIBE_METHOD_ID)
        : mistralApiKey
          ? []
          : methods;
  const codexDeviceMethod =
    !hinted && provider.driver === "codex" && state?.methods !== undefined
      ? codexSignInMethodId(visibleMethods.map((method) => method.id))
      : undefined;
  const codexDeviceUnavailable =
    !hinted &&
    provider.driver === "codex" &&
    state?.methods !== undefined &&
    codexDeviceMethod === undefined;
  const mistralVibeMethod =
    !hinted && mistralVibe && state?.methods !== undefined
      ? mistralSignInMethodId(visibleMethods.map((method) => method.id))
      : undefined;
  const mistralVibeUnavailable =
    !hinted && mistralVibe && state?.methods !== undefined && mistralVibeMethod === undefined;
  const hintedUnavailable = hinted && visibleMethods.length === 0;
  const authRepair = provider.auth.repair;
  // The status line says why a provider that is missing or turned off can't sign in.
  const canSignIn =
    !hideSignIn &&
    !active &&
    !needsExternalSetup &&
    !codexDeviceUnavailable &&
    !mistralVibeUnavailable &&
    !mistralApiKey &&
    !hintedUnavailable &&
    provider.setup?.canAuthenticate !== false &&
    provider.enabled &&
    provider.installed &&
    (hinted || provider.driver !== "codex" || codexDeviceMethod !== undefined) &&
    (hinted || !mistralVibe || mistralVibeMethod !== undefined);
  const signInDisabled = disabled || state === null;
  const canSignOut =
    !active && signedIn && (provider.auth.canLogout ?? provider.setup?.canAuthenticate);
  const showCallback =
    !loopback &&
    Boolean(url) &&
    (interaction?.type === "browser" ? interaction.acceptsCallback : !interaction);
  const usesCredentials =
    provider.driver === "antigravity" &&
    (provider.auth.type === "gemini-api-key" || provider.auth.type === "agent-platform");
  const status =
    active || state?.phase === "failed" || state?.phase === "cancelled"
      ? state.message
      : !provider.enabled
        ? gt`Turned off`
        : signedIn
          ? gt`Signed in`
          : isDiscovering
            ? gt`Discovering sign-in methods…`
            : !hinted &&
                (provider.driver === "codex" || mistralVibe) &&
                state?.methods === undefined &&
                !signedIn
              ? gt`Checking this host's sign-in.`
              : codexDeviceUnavailable && !signedIn
                ? gt`This host does not offer device-code sign-in from the phone.`
                : mistralVibeUnavailable && !signedIn
                  ? gt`This host does not offer Mistral AI Studio sign-in from the phone.`
                  : hintedUnavailable && !signedIn
                    ? gt`This host offers no sign-in the phone can run.`
                    : needsExternalSetup
                      ? isFleetBuild()
                        ? gt`This host has no sign-in the app can run yet.`
                        : gt`No in-app sign-in advertised. Follow the provider's docs to finish setup.`
                      : !provider.installed
                        ? gt`Not installed`
                        : usesCredentials
                          ? gt`Connect to load models`
                          : gt`Not signed in`;
  const hostStatus = hostLabel ? `${hostLabel} · ${status}` : status;
  // A provider with several sign-in methods picks one from a menu on the same control.
  const methodActions: MenuAction[] = visibleMethods.map((method) => ({
    id: `method:${method.id}`,
    title: method.name,
  }));
  const removableMethods = methods.filter((method) => method.canRemove);
  const removeActions: MenuAction[] = removableMethods.length
    ? [
        {
          id: "remove",
          title: gt`Remove incomplete connection`,
          attributes: { disabled: disabled || active || !canRemoveMethod },
          subactions: removableMethods.map((method) => ({
            id: `remove:${method.id}`,
            title: method.name,
            attributes: { destructive: true, disabled: disabled || active || !canRemoveMethod },
          })),
        },
      ]
    : [];
  function startSignIn(methodId?: string) {
    const advertised =
      methodId ??
      sharedMethodId ??
      (hinted
        ? visibleMethods[0]?.id
        : provider.driver === "codex"
          ? codexDeviceMethod
          : provider.driver === CLAUDE_DRIVER
            ? claudeSignInMethodId(methods.map((method) => method.id))
            : mistralVibe
              ? mistralVibeMethod
              : undefined);
    if (hinted || (sharedMethodId !== undefined && advertised === sharedMethodId)) {
      let flowId: string | null = null;
      void run(async () => {
        const result = await start({
          environmentId,
          input: {
            instanceId,
            ...(advertised ? { methodId: advertised } : {}),
            interactionKinds: PHONE_INTERACTION_KINDS,
          },
        });
        if (result._tag === "Success") {
          flowId = result.value.flowId;
          openSignInPageWhenReady(flowId);
        }
        return result;
      }).then((started) => {
        if (started && advertised !== undefined && advertised === sharedMethodId) {
          onSignInStarted?.(flowId);
        }
      });
      return;
    }
    if (provider.driver === "codex" && advertised !== CODEX_DEVICE_CODE_METHOD_ID) return;
    // Vibe starts only the Studio method the host advertised. An API key is a
    // different connection and must not fall through to another method.
    if (provider.driver === "mistral" && (!mistralVibe || advertised !== MISTRAL_VIBE_METHOD_ID))
      return;
    void run(async () => {
      const result = await start({
        environmentId,
        input: {
          instanceId,
          ...(advertised ? { methodId: advertised } : {}),
          interactionKinds: PHONE_INTERACTION_KINDS,
        },
      });
      if (result._tag === "Success") openSignInPageWhenReady(result.value.flowId);
      return result;
    });
  }
  function signOut() {
    Dialog.alert(
      gt`Sign out?`,
      gt`Running threads sharing this sign-in on ${{ environment: environment.label }} will stop. Thread history is kept.`,
      [
        { text: gt`Cancel`, style: "cancel" },
        {
          text: gt`Sign out`,
          style: "destructive",
          onPress: () => {
            void run(() => logout(target));
          },
        },
      ],
    );
  }
  function onMenuAction(id: string) {
    if (id === "signOut") signOut();
    // iOS keeps a disabled submenu's children selectable, so sign-in guards here too.
    else if (signInDisabled) return;
    else if (id.startsWith("remove:")) {
      if (active || !canRemoveMethod) return;
      const methodId = id.slice("remove:".length);
      if (!removableMethods.some((method) => method.id === methodId)) return;
      void run(() => removeMethod({ environmentId, input: { instanceId, methodId } }));
    } else if (id.startsWith("method:")) startSignIn(id.slice("method:".length));
    else if (id === "change") startSignIn();
  }
  const accountActions: MenuAction[] = [
    ...removeActions,
    ...(canSignIn
      ? [
          {
            id: "change",
            title: gt`Change account`,
            image: "person.crop.circle",
            attributes: { disabled: signInDisabled },
            ...(methodActions.length > 1
              ? {
                  subactions: methodActions.map((action) => ({
                    ...action,
                    attributes: { disabled: signInDisabled },
                  })),
                }
              : {}),
          },
        ]
      : []),
    ...(canSignOut
      ? [
          {
            id: "signOut",
            title: gt`Sign out`,
            image: "rectangle.portrait.and.arrow.right",
            attributes: { destructive: true, disabled: disabled || state === null },
          },
        ]
      : []),
  ];
  const trailing = pending ? (
    <View className="h-11 w-11 items-center justify-center">
      <AppActivityIndicator colorClassName="accent-icon" />
    </View>
  ) : !isFleetBuild() && needsExternalSetup && provider.setup?.documentationUrl ? (
    <ControlPill
      variant="pill"
      label={gt`Docs`}
      onPress={() => {
        void tryOpenExternalUrl(provider.setup!.documentationUrl!).then((opened) => {
          if (!opened) setError(gt`Could not open the provider docs.`);
        });
      }}
    />
  ) : active && state?.flowId ? (
    <ControlPill
      variant="pill"
      label={gt`Cancel`}
      accessibilityLabel={gt`Cancel ${{ provider: name }} sign-in`}
      disabled={disabled}
      onPress={() => {
        void run(() => cancel({ environmentId, input: { instanceId, flowId: state.flowId! } }));
      }}
    />
  ) : signedIn && !active && accountActions.length > 0 ? (
    <Menu
      accessible
      accessibilityRole="button"
      accessibilityLabel={gt`${{ provider: name }} account options`}
      title={name}
      actions={accountActions}
      onPressAction={({ nativeEvent }) => onMenuAction(nativeEvent.event)}
    >
      <ControlPill icon="ellipsis" accessibilityLabel={gt`${{ provider: name }} account options`} />
    </Menu>
  ) : canSignIn && !signedIn && methodActions.length > 1 && !signInDisabled ? (
    <Menu
      accessible
      accessibilityRole="button"
      accessibilityLabel={gt`Sign in to ${{ provider: name }}`}
      title={gt`Sign in with`}
      actions={[...methodActions, ...removeActions]}
      onPressAction={({ nativeEvent }) => onMenuAction(nativeEvent.event)}
    >
      <ControlPill
        variant="primary"
        label={gt`Sign in`}
        accessibilityLabel={gt`Sign in to ${{ provider: name }}`}
      />
    </Menu>
  ) : canSignIn && !signedIn ? (
    <ControlPill
      variant="primary"
      label={usesCredentials ? gt`Connect` : gt`Sign in`}
      accessibilityLabel={
        usesCredentials
          ? gt`Connect to ${{ provider: name }}`
          : gt`Sign in to ${{ provider: name }}`
      }
      disabled={signInDisabled}
      onPress={() => startSignIn()}
    />
  ) : null;
  // Another place on this screen shows this step: a route's key form sits under its own row.
  if (stepsOnly && showsSteps !== undefined && !showsSteps(interaction?.id)) return null;
  return (
    <View className={divider ? "border-t border-border-subtle" : undefined}>
      {stepsOnly ? (
        active && state?.message ? (
          <Text
            accessibilityLiveRegion="polite"
            className="px-4 pt-3 text-sm text-foreground-muted"
          >
            {state.message}
          </Text>
        ) : null
      ) : (
        <View
          className={
            stacked
              ? "min-h-16 items-start gap-3 px-4 py-3"
              : "min-h-16 flex-row items-center gap-3 px-4 py-3"
          }
        >
          <ProviderAccountSummary
            key={email}
            name={label ?? name}
            status={hostStatus}
            email={email}
          />
          {trailing}
        </View>
      )}
      {interaction?.type === "deviceCode" ||
      interaction?.type === "code" ||
      (authRepair && !signedIn && !active && !canSignIn && !hideSignIn) ||
      interaction?.type === "terminal" ||
      interaction?.type === "credentials" ||
      showCallback ||
      error ||
      auth.error ? (
        <View className="gap-2 px-4 pb-3">
          {interaction?.type === "deviceCode" ? (
            <>
              <Text selectable className="text-foreground">
                <T>
                  Enter code <Var>{interaction.userCode}</Var> on the sign-in page.
                </T>
              </Text>
              <SettingsActionRow
                icon="doc.on.doc"
                label={gt`Copy code`}
                onPress={() => copyTextWithHaptic(interaction.userCode)}
              />
            </>
          ) : null}
          {interaction?.type === "code" ? (
            <>
              <Text className="text-sm text-foreground-muted">
                {gt`Open the sign-in page, then enter the code it shows.`}
              </Text>
              <TextInput
                accessibilityLabel={interaction.label}
                className="rounded-lg border border-border-subtle px-3 py-2 text-base text-foreground"
                placeholderTextColorClassName="accent-foreground-muted"
                placeholder={interaction.format ?? interaction.label}
                autoCapitalize="none"
                autoCorrect={false}
                editable={!disabled}
                maxLength={4_096}
                value={values.code ?? ""}
                onChangeText={(value) =>
                  setDraft({ id: draftId, values: { ...values, code: value } })
                }
              />
              <SettingsActionRow
                icon="arrow.right"
                label={gt`Continue`}
                disabled={disabled || !values.code?.trim()}
                onPress={() => {
                  void send({ type: "code", value: values.code!.trim() }).then((sent) => {
                    if (sent) setDraft({ id: "", values: {} });
                  });
                }}
              />
            </>
          ) : null}
          {authRepair && !signedIn && !active && !canSignIn && !hideSignIn ? (
            <RepairActions
              environmentId={environmentId}
              descriptor={authRepair}
              disabled={disabled}
            />
          ) : null}
          {interaction?.type === "terminal" ? (
            signIn.step === "browser" && signIn.capture === "external" ? (
              <SettingsActionRow
                icon="globe"
                label={gt`Open sign-in page`}
                disabled={disabled}
                onPress={() => {
                  void tryOpenExternalUrl(signIn.url, "provider-auth").then((opened) => {
                    if (!opened) setError(gt`Could not open the sign-in page.`);
                  });
                }}
              />
            ) : (
              <Text className="text-sm text-foreground-muted">
                {gt`Finish sign-in in the prompt below.`}
              </Text>
            )
          ) : null}
          {provider.driver === CLAUDE_DRIVER && interaction?.type === "terminal" ? (
            hasNativeTerminalSurface() && state?.flowId ? (
              <HostPromptTerminal
                terminalKey={`${state.flowId}:${interaction.id}`}
                output={interaction.output}
                disabled={disabled}
                onInput={sendTerminalKey}
              />
            ) : (
              <Text className="text-sm text-foreground-muted">
                {gt`This phone can't show the sign-in prompt. Finish it on the host.`}
              </Text>
            )
          ) : null}
          {interaction?.type === "credentials" ? (
            <>
              {submitLabel === undefined ? (
                <Text className="text-sm text-foreground-muted">
                  {gt`API key fallback. This is not a subscription account.`}
                </Text>
              ) : null}
              {interaction.fields.map((entry) => (
                <View key={entry.name}>{field(entry.name, entry.label, entry.secret)}</View>
              ))}
              <SettingsActionRow
                icon="person.crop.circle"
                label={submitLabel ?? gt`Connect`}
                disabled={disabled}
                onPress={() => {
                  void send({ type: "credentials", values }).then((sent) => {
                    if (sent) setDraft({ id: "", values: {} });
                  });
                }}
              />
            </>
          ) : null}
          {showCallback ? (
            <>
              {field("callback", gt`Final localhost URL`, false)}
              <SettingsActionRow
                icon="arrow.right"
                label={gt`Continue`}
                disabled={disabled || !values.callback?.trim()}
                onPress={() => {
                  if (!state?.flowId) return;
                  void run(() =>
                    complete({
                      environmentId,
                      input: { instanceId, flowId: state.flowId!, callbackUrl: values.callback! },
                    }),
                  ).then((sent) => {
                    if (sent) setDraft({ id: "", values: {} });
                  });
                }}
              />
            </>
          ) : null}
          {signIn.step === "expired" || signIn.step === "failed" || signIn.step === "cancelled" ? (
            <SettingsActionRow
              icon="arrow.right"
              label={gt`Try again`}
              disabled={disabled}
              onPress={() => startSignIn()}
            />
          ) : null}
          {error || auth.error ? (
            <Text accessibilityRole="alert" className="text-danger-foreground">
              {error ?? auth.error}
            </Text>
          ) : null}
        </View>
      ) : null}
      {loopback && signIn.step === "browser" ? (
        <SubscriptionSignInSheet
          authorizationUrl={signIn.url}
          onComplete={(callbackUrl) => {
            if (!state?.flowId) return;
            void run(() =>
              complete({
                environmentId,
                input: { instanceId, flowId: state.flowId!, callbackUrl },
              }),
            );
          }}
          onCancel={() => {
            if (!state?.flowId) return;
            void run(() => cancel({ environmentId, input: { instanceId, flowId: state.flowId! } }));
          }}
        />
      ) : null}
      {url && !loopback ? (
        <SettingsActionRow
          icon="globe"
          label={gt`Open sign-in page`}
          disabled={disabled}
          onPress={() => openSignInPage(url)}
        />
      ) : null}
    </View>
  );
}

function ProviderAccountSummary({
  name,
  status,
  email,
}: {
  readonly name: string;
  readonly status: string | null | undefined;
  readonly email: string | undefined;
}) {
  const gt = useGT();
  const [revealed, setRevealed] = useState(false);
  const content = (
    <>
      <Text textRole="body" className="text-foreground" numberOfLines={1}>
        {name}
      </Text>
      <Text accessibilityLiveRegion="polite" textRole="footnote" className="text-foreground-muted">
        {email ? `${status} · ${revealed ? email : "••••••@••••••"}` : status}
      </Text>
    </>
  );
  if (!email) {
    return (
      <View
        accessible
        accessibilityLabel={[name, status].filter(Boolean).join(", ")}
        className="min-w-0 shrink grow gap-0.5"
      >
        {content}
      </View>
    );
  }
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={[name, status, revealed ? email : null].filter(Boolean).join(", ")}
      accessibilityHint={revealed ? gt`Hides the account email` : gt`Reveals the account email`}
      onPress={() => setRevealed((value) => !value)}
      className="min-w-0 shrink grow gap-0.5"
    >
      {content}
    </Pressable>
  );
}
