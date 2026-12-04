import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import { part, plural, T, useGT, Var } from "gt-react-native";
import * as Dialog from "../../components/ui/Dialog";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
  type AtomCommandResult,
} from "@t3tools/client-runtime/state/runtime";
import {
  AuthProvidersManageScope,
  isManagedDriverAllowed,
  type ProviderAuthResponse,
  type ServerProvider,
} from "@t3tools/contracts";
import type { TerminalOutputState } from "@t3tools/client-runtime/state/terminal";
import { useAtomValue } from "@effect/atom-react";
import { useMemo, useRef, useState } from "react";
import { Pressable, TextInput, useWindowDimensions, View } from "react-native";
import { tryOpenExternalUrl } from "../../lib/openExternalUrl";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { m } from "../../i18n/messages";

import type { MenuAction } from "@react-native-menu/menu";

import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { AppText as Text } from "../../components/ui/AppText";
import { ControlPill } from "../../components/ui/ControlPill";
import { Menu } from "../../components/ui/Menu";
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
import { AddClaudeAccount, ClaudeAccount } from "./ClaudeAccounts";
import { CLAUDE_DRIVER, DEFAULT_CLAUDE_INSTANCE_ID } from "./claude-accounts";
import { FleetAttentionSection } from "./FleetAttentionSection";
import { FleetOperationCard, useFleetOperationStarter } from "./FleetOperations";
import { useAgentFleetSignIn } from "./useAgentFleetSignIn";
import { useFleet } from "../connection/useFleetView";
import { useSettingsEnvironmentFilter, type SettingsTarget } from "./settings-environment-filter";
import { SubscriptionSignInSheet } from "./SubscriptionSignInSheet";
import { UsageAccessSection } from "./UsageAccessSection";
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
  isSubscriptionDriver,
  MISTRAL_VIBE_METHOD_ID,
  mistralSignInMethodId,
  subscriptionAccountLinks,
  subscriptionSignInStep,
  type SubscriptionRestriction,
} from "@t3tools/shared/subscriptionAccounts";

export function SettingsProviderAccountsRouteScreen() {
  const gt = useGT();
  const environmentMenu = useSettingsEnvironmentMenu();
  const { selectedTargets } = useSettingsEnvironmentFilter();
  const permittedEnvironments = useEnvironmentsWithScope(selectedTargets, AuthProvidersManageScope);
  const providersByEnvironment = useAtomValue(environmentPresentations.providersByEnvironmentAtom);
  const insets = useSafeAreaInsets();
  const fleet = useFleet();
  const operations = useFleetOperationStarter(fleet.coordinator);
  return (
    <SettingsScreen title={gt`Providers`} menus={[environmentMenu]}>
      <ScreenScrollView
        className="flex-1"
        contentInsetAdjustmentBehavior="automatic"
        contentContainerClassName="gap-6 px-5 pt-4"
        contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 18) + 18 }}
      >
        {selectedTargets.length === 0 ? (
          <Text className="text-foreground-muted">
            <T>Select a connected environment.</T>
          </Text>
        ) : (
          <>
            <FleetAttentionSection fleet={fleet} operations={operations} />
            {fleet.coordinator !== null
              ? operations.operationIds.map((operationId) => (
                  <FleetOperationCard
                    key={operationId}
                    coordinator={fleet.coordinator!}
                    operationId={operationId}
                    members={fleet.view?.model.hosts.map((host) => host.member) ?? []}
                  />
                ))
              : null}
            <SubscriptionAccountList
              targets={selectedTargets.filter((environment) =>
                permittedEnvironments.has(environment.environmentId),
              )}
              providersByEnvironment={providersByEnvironment}
              fleet={fleet}
              operations={operations}
            />
            {selectedTargets.map((environment) => (
              <SettingsSection key={environment.environmentId} title={environment.label}>
                {!permittedEnvironments.has(environment.environmentId) ? (
                  <View className="gap-1 p-4">
                    <Text className="text-base text-foreground">
                      <T>Limited permissions</T>
                    </Text>
                    <Text className="text-sm text-foreground-muted">
                      {gt`This session can view ${{ environment: environment.label }}'s providers but can't change their settings.`}
                    </Text>
                  </View>
                ) : (
                  <EnvironmentProviders
                    environment={environment}
                    providers={managedProviders(environment, providersByEnvironment)}
                  />
                )}
              </SettingsSection>
            ))}
          </>
        )}
        <UsageAccessSection />
      </ScreenScrollView>
    </SettingsScreen>
  );
}

type SubscriptionLink = ReturnType<typeof subscriptionAccountLinks>[number];

function SubscriptionAccountList({
  targets,
  providersByEnvironment,
  fleet,
  operations,
}: {
  readonly targets: readonly SettingsTarget[];
  readonly providersByEnvironment: ReadonlyMap<string, ReadonlyArray<ServerProvider>>;
  readonly fleet: ReturnType<typeof useFleet>;
  readonly operations: ReturnType<typeof useFleetOperationStarter>;
}) {
  const gt = useGT();
  const snapshots = targets.flatMap((environment) =>
    managedProviders(environment, providersByEnvironment)
      .filter((provider) => isSubscriptionDriver(provider.driver))
      .map((provider) => ({
        environmentId: environment.environmentId,
        environmentLabel: environment.label,
        instanceId: provider.instanceId,
        driver: provider.driver,
        displayName: provider.displayName,
        enabled: provider.enabled,
        installed: provider.installed,
        auth: {
          status: provider.auth.status,
          ...(provider.auth.type ? { type: provider.auth.type } : {}),
          ...(provider.auth.email ? { email: provider.auth.email } : {}),
          ...(provider.auth.label ? { label: provider.auth.label } : {}),
          ...(provider.auth.profileId ? { profileId: provider.auth.profileId } : {}),
        },
      })),
  );
  const links = subscriptionAccountLinks(snapshots);
  const accounts = links.filter((entry) => entry.kind === "account");
  const apiKeys = links.filter((entry) => entry.kind === "api-key");
  if (accounts.length === 0 && apiKeys.length === 0) return null;
  const cards = (entries: typeof links) =>
    entries.map((entry, index) => (
      <SubscriptionCard
        key={entry.key}
        entry={entry}
        targets={targets}
        providersByEnvironment={providersByEnvironment}
        fleet={fleet}
        operations={operations}
        // Several cards of one agent share its extra accounts; the first one offers them.
        moreAccounts={entries.findIndex((other) => other.driver === entry.driver) === index}
      />
    ));
  return (
    <>
      {accounts.length > 0 ? (
        <SettingsSection title={gt`Subscriptions`}>{cards(accounts)}</SettingsSection>
      ) : null}
      {apiKeys.length > 0 ? (
        <SettingsSection title={gt`API keys`}>{cards(apiKeys)}</SettingsSection>
      ) : null}
    </>
  );
}

function SubscriptionCard({
  entry,
  targets,
  providersByEnvironment,
  fleet,
  operations,
  moreAccounts,
}: {
  readonly entry: SubscriptionLink;
  readonly targets: readonly SettingsTarget[];
  readonly providersByEnvironment: ReadonlyMap<string, ReadonlyArray<ServerProvider>>;
  readonly fleet: ReturnType<typeof useFleet>;
  readonly operations: ReturnType<typeof useFleetOperationStarter>;
  readonly moreAccounts: boolean;
}) {
  const gt = useGT();
  const fleetSignIn = useAgentFleetSignIn({
    fleet,
    operations,
    driver: entry.driver as ServerProvider["driver"],
    instanceId: entry.hosts[0]?.instanceId as ServerProvider["instanceId"] | undefined,
  });
  // A subscription the fleet shares is signed in once, on the coordinator; the other hosts wait
  // for it and keep their own sign-in only as the fallback once the coordinator has it.
  const plan = entry.kind === "account" ? fleetSignIn?.plan : undefined;
  const shared = plan?.kind === "shared" ? plan : undefined;
  const coordinatorSignedIn = shared !== undefined && fleetSignIn!.signedIn > 0;
  const remaining = shared === undefined ? 0 : fleetSignIn!.hosts - fleetSignIn!.signedIn;
  const count = fleetSignIn?.hosts ?? 0;
  const description =
    shared !== undefined
      ? fleetSignIn!.signedIn === 0
        ? gt`Sign in once. RoboCode shares it with ${plural(
            { count },
            { "=1": "your host", other: part`all ${{ count }} hosts` },
          )}.`
        : remaining > 0
          ? gt`Shared with ${{ signedIn: fleetSignIn!.signedIn }} of ${{ count }} hosts.`
          : gt`Shared with ${plural({ count }, { "=1": "your host", other: part`${{ count }} hosts` })}.`
      : plan?.kind === "per-host"
        ? gt`This agent keeps its sign-in on each host. Sign in on each host below.`
        : subscriptionRestrictionCopy(entry.restriction, gt);
  const claudeHosts =
    moreAccounts && entry.driver === "claudeAgent"
      ? targets.filter(
          (environment) =>
            entry.hosts.some((host) => host.environmentId === environment.environmentId) &&
            isManagedDriverAllowed(environment.serverConfig.managedPolicy, CLAUDE_DRIVER),
        )
      : [];
  return (
    <View className="border-t border-border-subtle">
      <View className="gap-1 px-4 pt-3">
        <Text className="text-base text-foreground">
          {entry.account
            ? gt`${{ provider: entry.label }} · ${{ account: entry.account }}`
            : entry.label}
        </Text>
        <Text className="text-sm text-foreground-muted">{description}</Text>
      </View>
      {shared !== undefined && coordinatorSignedIn && remaining > 0 ? (
        <SettingsActionRow
          icon="person.2"
          label={gt`Share with the other ${plural(
            { remaining },
            { "=1": "host", other: part`${{ remaining }} hosts` },
          )}`}
          onPress={fleetSignIn!.shareNow}
        />
      ) : null}
      {entry.hosts.map((host) => {
        const environment = targets.find(
          (candidate) => candidate.environmentId === host.environmentId,
        );
        const provider = providersByEnvironment
          .get(host.environmentId)
          ?.find((candidate) => candidate.instanceId === host.instanceId);
        if (!environment || !provider) return null;
        const onCoordinator = shared?.signInHost === host.environmentId;
        const account = (
          <ProviderAccount
            key={`${host.environmentId}:${host.instanceId}`}
            environment={environment}
            provider={provider}
            divider={false}
            hostLabel={host.environmentLabel}
            {...(onCoordinator
              ? { sharedMethodId: shared.method.id, onSignInStarted: fleetSignIn!.shareWhenDone }
              : {})}
            hideSignIn={shared !== undefined && !onCoordinator && !coordinatorSignedIn}
          />
        );
        // The default Claude instance is the agent itself; only an extra account has its own row.
        if (
          provider.driver === CLAUDE_DRIVER &&
          provider.instanceId !== DEFAULT_CLAUDE_INSTANCE_ID
        ) {
          return (
            <View key={`${host.environmentId}:${host.instanceId}`}>
              <ClaudeAccount environment={environment} provider={provider} />
              {entry.kind === "account" &&
              provider.setup?.canAuthenticate &&
              provider.auth.status !== "authenticated"
                ? account
                : null}
            </View>
          );
        }
        return account;
      })}
      {claudeHosts.length > 0 ? <MoreClaudeAccounts environments={claudeHosts} /> : null}
    </View>
  );
}

/** Extra Claude accounts are an advanced choice: one collapsed row, then the host to add it on. */
function MoreClaudeAccounts({
  environments,
}: {
  readonly environments: readonly SettingsTarget[];
}) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  return open ? (
    <>
      <Text className="px-4 pt-3 text-sm text-foreground-muted">
        {gt`Use a second ${{ provider: "Claude" }} account alongside the first. Pick the host it lives on.`}
      </Text>
      {environments.map((environment) => (
        <AddClaudeAccount key={environment.environmentId} environment={environment} />
      ))}
    </>
  ) : (
    <SettingsActionRow
      icon="chevron.down"
      label={gt`More accounts`}
      onPress={() => setOpen(true)}
    />
  );
}

function subscriptionRestrictionCopy(
  restriction: SubscriptionRestriction,
  gt: ReturnType<typeof useGT>,
) {
  switch (restriction) {
    case "codex-host-session":
      return gt`ChatGPT sign-in stays on this host. When this host offers a device code, open the provider page and enter the code there. Another host needs its own sign-in. The session is not copied.`;
    case "claude-host-login":
      return gt`Claude Code stores the subscription on this host. Sign in opens the provider page in the phone browser. A one-time code is typed into that same host prompt when this phone can show it. The app does not keep the code or the session. Another host needs its own sign-in.`;
    case "mistral-vibe":
      return gt`The phone opens this host's Mistral AI Studio page. The host checks that sign-in until it finishes. There is no callback, and the session is not copied. An API key is a different connection. Another host needs its own sign-in.`;
    case "mistral-api-key":
      return gt`This host holds a Mistral API key. That is not Vibe subscription sign-in, and the key is not copied.`;
    case "api-key-fallback":
      return gt`API key fallback. This is not a subscription account.`;
  }
}

function EnvironmentProviders({
  environment,
  providers,
}: {
  readonly environment: SettingsTarget;
  readonly providers: ReadonlyArray<ServerProvider>;
}) {
  const accounts = providers.filter(
    (provider) => canManageProvider(provider) && !isSubscriptionDriver(provider.driver),
  );
  if (providers.length > 0 && providers.every((provider) => isSubscriptionDriver(provider.driver)))
    return null;
  return (
    <>
      {accounts.map((provider, index) => (
        <ProviderAccount
          key={provider.instanceId}
          environment={environment}
          provider={provider}
          divider={index > 0}
        />
      ))}
      {accounts.length === 0 ? (
        <Text className="p-4 text-foreground-muted">
          {isFleetBuild() ? (
            <T>No agent on this host offers a sign-in.</T>
          ) : (
            <T>Configure a provider with in-app sign-in in web or desktop Settings.</T>
          )}
        </Text>
      ) : null}
    </>
  );
}

/**
 * Providers the environment's managed policy allows; the rest cannot run or sign in. Mistral is
 * one agent, the dedicated driver, so the registry's Mistral Vibe instance is not a second one.
 */
function managedProviders(
  environment: SettingsTarget,
  providersByEnvironment: ReadonlyMap<string, ReadonlyArray<ServerProvider>>,
) {
  return (providersByEnvironment.get(environment.environmentId) ?? []).filter(
    (provider) =>
      isManagedDriverAllowed(environment.serverConfig.managedPolicy, provider.driver) &&
      !isRegistryMistralVibe(environment, provider),
  );
}

function isRegistryMistralVibe(environment: SettingsTarget, provider: ServerProvider) {
  if (provider.driver !== "acpRegistry") return false;
  const config = environment.serverConfig.settings?.providerInstances[provider.instanceId]?.config;
  return (
    typeof config === "object" &&
    config !== null &&
    (config as { agentId?: unknown }).agentId === "mistral-vibe"
  );
}

function canManageProvider(provider: ServerProvider) {
  return Boolean(
    provider.setup?.canAuthenticate || (provider.driver === "acpRegistry" && provider.installed),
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

function ProviderAccount({
  environment,
  provider,
  divider,
  hostLabel,
  sharedMethodId,
  onSignInStarted,
  hideSignIn = false,
}: {
  readonly environment: SettingsTarget;
  readonly provider: ServerProvider;
  readonly divider: boolean;
  readonly hostLabel?: string;
  /** The fleet shares this method's sign-in from this host: a plain "Sign in" starts it. */
  readonly sharedMethodId?: string;
  /** Called once a sign-in with `sharedMethodId` has started here. */
  readonly onSignInStarted?: () => void;
  /** Another host's sign-in will be shared here, so this row offers none of its own. */
  readonly hideSignIn?: boolean;
}) {
  const gt = useGT();
  const environmentId = environment.environmentId;
  const instanceId = provider.instanceId;
  const target = { environmentId, input: { instanceId } };
  const auth = useEnvironmentQuery(serverEnvironment.providerAuthState(target));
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
      void run(() =>
        start({
          environmentId,
          input: {
            instanceId,
            ...(advertised ? { methodId: advertised } : {}),
            interactionKinds: PHONE_INTERACTION_KINDS,
          },
        }),
      ).then((started) => {
        if (started && advertised !== undefined && advertised === sharedMethodId) {
          onSignInStarted?.();
        }
      });
      return;
    }
    if (provider.driver === "codex" && advertised !== CODEX_DEVICE_CODE_METHOD_ID) return;
    // Vibe starts only the Studio method the host advertised. An API key is a
    // different connection and must not fall through to another method.
    if (provider.driver === "mistral" && (!mistralVibe || advertised !== MISTRAL_VIBE_METHOD_ID))
      return;
    void run(() =>
      start({
        environmentId,
        input: {
          instanceId,
          ...(advertised ? { methodId: advertised } : {}),
          interactionKinds: PHONE_INTERACTION_KINDS,
        },
      }),
    );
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
  return (
    <View className={divider ? "border-t border-border-subtle" : undefined}>
      <View
        className={
          stacked
            ? "min-h-16 items-start gap-3 px-4 py-3"
            : "min-h-16 flex-row items-center gap-3 px-4 py-3"
        }
      >
        <ProviderAccountSummary key={email} name={name} status={hostStatus} email={email} />
        {trailing}
      </View>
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
            <Text selectable className="text-foreground">
              <T>
                Enter code <Var>{interaction.userCode}</Var> on the sign-in page.
              </T>
            </Text>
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
                {subscriptionRestrictionCopy(
                  signIn.step === "host-local" ? signIn.restriction : "codex-host-session",
                  gt,
                )}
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
                {gt`This phone cannot attach to the host prompt. Sign-in continues when that host finishes. A one-time code for this same attempt still has to be entered on the host prompt.`}
              </Text>
            )
          ) : null}
          {interaction?.type === "credentials" ? (
            <>
              <Text className="text-sm text-foreground-muted">
                {subscriptionRestrictionCopy("api-key-fallback", gt)}
              </Text>
              {interaction.fields.map((entry) => (
                <View key={entry.name}>{field(entry.name, entry.label, entry.secret)}</View>
              ))}
              <SettingsActionRow
                icon="person.crop.circle"
                label={gt`Connect`}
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
          onPress={() => {
            void (async () => {
              if (
                interaction?.type === "browser" &&
                interaction.requiresConsent &&
                !(await send({ type: "browser", action: "accept" }))
              )
                return;
              if (!(await tryOpenExternalUrl(url, "provider-auth")))
                setError(gt`Could not open the sign-in page.`);
            })().catch(() => setError(gt`Could not open the sign-in page.`));
          }}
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
