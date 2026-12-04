import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { m } from "~/i18n/messages";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
  type AtomCommandResult,
} from "@t3tools/client-runtime/state/runtime";
import type {
  EnvironmentId,
  ProviderAuthRespondInput,
  ProviderAuthResponse,
  ProviderInstanceId,
  ServerProvider,
} from "@t3tools/contracts";
import { msg, T, useGT, useMessages, Var } from "gt-react";
import { lazy, Suspense, useRef, useState, type ReactNode } from "react";
import { CopyIcon, EllipsisIcon } from "lucide-react";

import { writeTextToClipboard } from "../../hooks/useCopyToClipboard";
import { isWebUrl } from "../../browser/webUrl";
import { ensureLocalApi } from "../../localApi";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { SettingsRow } from "./settingsLayout";
import { RedactedSensitiveText } from "./RedactedSensitiveText";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { APP_INTERACTION_KINDS } from "../fleet/useAgentFleetSignIn";

const ProviderAuthTerminal = lazy(() => import("./ProviderAuthTerminal"));

export function ProviderAuthenticationSection({
  environmentId,
  environmentLabel,
  instanceId,
  provider,
  readOnly,
  title,
  stepsOnly = false,
  agentLabel,
}: {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
  readonly instanceId: ProviderInstanceId;
  readonly provider: ServerProvider;
  readonly readOnly: boolean;
  /** What the row is called; "Account" by default. An agent's screen names the host. */
  readonly title?: ReactNode;
  /** Only the steps of a running sign-in, under a button that started it elsewhere. */
  readonly stepsOnly?: boolean;
  /**
   * RoboCode's agent screen: the row is one host of `agentLabel`. It says its state in plain
   * words, offers one Sign in, and keeps Change account and Sign out in a menu.
   */
  readonly agentLabel?: string;
}) {
  const onAgentScreen = agentLabel !== undefined;
  const gt = useGT();
  const target = { environmentId, input: { instanceId } };
  const query = useEnvironmentQuery(serverEnvironment.providerAuthState(target), useMessages());
  const commands = { reportFailure: false, reportDefect: false };
  const start = useAtomCommand(serverEnvironment.startProviderAuth, commands);
  const respond = useAtomCommand(serverEnvironment.respondProviderAuth, commands);
  const complete = useAtomCommand(serverEnvironment.completeProviderAuth, commands);
  const cancel = useAtomCommand(serverEnvironment.cancelProviderAuth, commands);
  const logout = useAtomCommand(serverEnvironment.logoutProviderAuth, commands);
  const [methodId, setMethodId] = useState("");
  const [draft, setDraft] = useState({ id: "", values: {} as Record<string, string> });
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const pendingRef = useRef(false);
  const terminalQueue = useRef<ProviderAuthRespondInput[]>([]);
  const terminalSending = useRef(false);
  const auth = query.data;
  const interaction = auth?.interaction;
  const active =
    auth?.phase === "starting" || auth?.phase === "waiting" || auth?.phase === "verifying";
  const signedIn =
    provider.auth.status === "authenticated" ||
    (provider.auth.status === "unknown" && auth?.phase === "succeeded");
  const isDiscovering =
    provider.driver === "acpRegistry" &&
    !active &&
    !signedIn &&
    !query.error &&
    auth?.methods === undefined;
  const needsExternalSetup =
    !active &&
    !signedIn &&
    (provider.setup?.canAuthenticate === false ||
      (provider.driver === "acpRegistry" && auth?.methods?.length === 0));
  const usesCredentials =
    provider.driver === "antigravity" &&
    (provider.auth.type === "gemini-api-key" || provider.auth.type === "agent-platform");
  const version = provider.installedVersion ?? provider.version;
  const accountDescription = active
    ? auth?.phase === "starting"
      ? (auth.message ?? (usesCredentials ? gt`Connecting…` : gt`Starting sign-in…`))
      : auth?.phase === "verifying"
        ? usesCredentials
          ? gt`Checking credentials and loading models…`
          : gt`Checking your account…`
        : interaction?.type === "terminal"
          ? gt`Complete sign-in in the terminal below.`
          : interaction?.type === "credentials"
            ? gt`Enter your credentials below.`
            : interaction?.type === "code"
              ? gt`Sign in in your browser, then enter the code it shows below.`
              : gt`Finish signing in in your browser.`
    : onAgentScreen
      ? signedIn
        ? version
          ? gt`Signed in · ${{ version }}`
          : gt`Signed in`
        : isDiscovering
          ? gt`Checking how this agent signs in…`
          : needsExternalSetup
            ? gt`This agent cannot be signed in from RoboCode. Follow its setup guide.`
            : version
              ? gt`Needs sign-in · ${{ version }}`
              : gt`Needs sign-in`
      : signedIn
        ? gt`Signed in.`
        : isDiscovering
          ? gt`Discovering sign-in methods…`
          : needsExternalSetup
            ? gt`No in-app sign-in advertised. Follow the provider's docs to finish setup.`
            : usesCredentials
              ? gt`Connect on ${{ environment: environmentLabel }} to load models.`
              : gt`Sign in on ${{ environment: environmentLabel }}.`;
  const statusMessage = auth?.phase === "failed" ? auth.message : null;
  const failedText = onAgentScreen
    ? gt`Sign-in did not finish. Try again.`
    : gt`Provider sign-in failed. Try again.`;
  const disabled = readOnly || pending || query.error !== null || isDiscovering;
  const draftId = `${auth?.flowId ?? ""}:${interaction?.id ?? ""}`;
  const values = draft.id === draftId ? draft.values : {};
  const url =
    interaction?.type === "browser" ||
    interaction?.type === "deviceCode" ||
    interaction?.type === "code"
      ? interaction.url
      : auth?.authorizationUrl;

  async function run(command: () => Promise<AtomCommandResult<unknown, unknown>>) {
    if (pendingRef.current) return false;
    pendingRef.current = true;
    setPending(true);
    setError(null);
    let succeeded = false;
    try {
      const result = await command();
      if (result._tag === "Success") succeeded = true;
      else if (!isAtomCommandInterrupted(result)) {
        const failure = squashAtomCommandFailure(result);
        setError(
          failure instanceof Error
            ? (thrownErrorMessage(failure, m) ?? failure.message)
            : failedText,
        );
      }
    } catch {
      setError(failedText);
    }
    pendingRef.current = false;
    setPending(false);
    return succeeded;
  }

  async function send(response: ProviderAuthResponse) {
    if (!auth?.flowId || !interaction) return false;
    return run(() =>
      respond({
        environmentId,
        input: { instanceId, flowId: auth.flowId!, interactionId: interaction.id, response },
      }),
    );
  }

  async function openBrowser() {
    if (!url || readOnly) return;
    if (!isWebUrl(url)) {
      setError(gt`This sign-in link is not a web address, so it was not opened.`);
      return;
    }
    const requiresConsent = interaction?.type === "browser" && interaction.requiresConsent;
    // Reserve tabs before awaiting consent; browsers block later opens.
    const pending = requiresConsent && !window.desktopBridge ? window.open("", "_blank") : null;
    if (pending) pending.opener = null;
    try {
      if (requiresConsent && !(await send({ type: "browser", action: "accept" }))) {
        pending?.close();
        return;
      }
      if (pending) pending.location.href = url;
      else await ensureLocalApi().shell.openExternal(url);
      setError(null);
    } catch {
      pending?.close();
      setError(gt`Could not open the sign-in page. Copy the link and open it in your browser.`);
    }
  }

  const canSignOut = provider.auth.canLogout ?? provider.setup?.canAuthenticate;
  function startSignIn() {
    void run(() =>
      start({
        environmentId,
        input: {
          instanceId,
          interactionKinds: APP_INTERACTION_KINDS,
          ...(methodId && auth?.methods?.some((method) => method.id === methodId)
            ? { methodId }
            : {}),
        },
      }),
    );
  }
  function signOut() {
    void ensureLocalApi()
      .dialogs.confirm(
        onAgentScreen
          ? gt`Sign out of ${{ agent: agentLabel }} on ${{ host: environmentLabel }}? Running ${{ agent: agentLabel }} threads on ${{ host: environmentLabel }} stop. History is kept.`
          : gt`Sign out of ${{ provider: provider.displayName ?? provider.driver }} on ${{ environment: environmentLabel }}? This stops running threads that share this sign-in. Thread history is kept.`,
        onAgentScreen ? { variant: "destructive" } : undefined,
      )
      .then((confirmed) => {
        if (confirmed) void run(() => logout(target));
      });
  }

  function updateDraft(name: string, value: string) {
    setDraft({ id: draftId, values: { ...values, [name]: value } });
  }

  if (stepsOnly && !active && !error && !statusMessage) return null;

  return (
    <SettingsRow
      title={title ?? gt`Account`}
      description={
        signedIn && !active && provider.auth.email?.trim() ? (
          <span>
            <T>
              Signed in as{" "}
              <RedactedSensitiveText
                key={provider.auth.email}
                value={provider.auth.email}
                ariaLabel={gt`Toggle account email visibility`}
                revealTooltip={gt`Click to reveal email`}
                hideTooltip={gt`Click to hide email`}
                className="max-w-full truncate"
              />
            </T>
          </span>
        ) : (
          <span role="status">{accountDescription}</span>
        )
      }
      status={
        statusMessage ? (
          <p role="status" className="[overflow-wrap:anywhere]">
            {statusMessage}
          </p>
        ) : undefined
      }
      control={
        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          {!stepsOnly && !onAgentScreen && !active && (auth?.methods?.length ?? 0) > 1 ? (
            <Select
              value={auth?.methods?.some((method) => method.id === methodId) ? methodId : ""}
              disabled={disabled}
              onValueChange={(value) => setMethodId(value ?? "")}
            >
              <SelectTrigger size="sm" aria-label={gt`Sign-in method`} className="w-44">
                <SelectValue>
                  {auth?.methods?.find((method) => method.id === methodId)?.name ??
                    gt`Provider default`}
                </SelectValue>
              </SelectTrigger>
              <SelectPopup>
                <SelectItem value="">
                  <T>Provider default</T>
                </SelectItem>
                {auth?.methods?.map((method) => (
                  <SelectItem key={method.id} value={method.id}>
                    {method.name}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          ) : null}
          {url ? (
            <>
              <Button
                size="sm"
                variant="outline"
                disabled={disabled}
                onClick={() => void openBrowser()}
              >
                {onAgentScreen ? gt`Open sign-in page` : <T>Open browser</T>}
              </Button>
              <SharedTooltipTrigger
                render={
                  <Button
                    aria-label={gt`Copy sign-in link`}
                    size="icon-sm"
                    variant="ghost-muted"
                    disabled={disabled}
                    onClick={() => {
                      // Copy during the click to retain clipboard activation; consent must still be
                      // recorded before use.
                      const copied = writeTextToClipboard(url, {
                        target: "Provider sign-in link",
                        unavailableMessage: msg(
                          "Clipboard API is unavailable while copying Provider sign-in link.",
                        ),
                        failureMessage: msg(
                          "Failed to copy Provider sign-in link to the clipboard.",
                        ),
                      });
                      void (async () => {
                        await copied;
                        if (interaction?.type === "browser" && interaction.requiresConsent)
                          await send({ type: "browser", action: "accept" });
                      })().catch(() => setError(gt`Could not copy the sign-in link.`));
                    }}
                  >
                    <CopyIcon />
                  </Button>
                }
                label={
                  <>
                    <T>Copy sign-in link</T>
                  </>
                }
              />
            </>
          ) : null}
          <>
            {needsExternalSetup && provider.setup?.documentationUrl ? (
              <Button
                size="sm"
                variant="outline"
                render={
                  <a href={provider.setup.documentationUrl} target="_blank" rel="noreferrer" />
                }
              >
                <T>Open docs</T>
              </Button>
            ) : active && auth?.flowId ? (
              <Button
                size="sm"
                variant="ghost-muted"
                aria-label={gt`Cancel sign-in`}
                disabled={disabled}
                onClick={() =>
                  void run(() =>
                    cancel({ environmentId, input: { instanceId, flowId: auth.flowId! } }),
                  )
                }
              >
                <T>Cancel</T>
              </Button>
            ) : !stepsOnly &&
              !active &&
              !(onAgentScreen && signedIn) &&
              !needsExternalSetup &&
              provider.setup?.canAuthenticate !== false ? (
              <Button
                size="sm"
                variant="outline"
                disabled={disabled || !provider.enabled || !provider.installed || !auth}
                onClick={startSignIn}
              >
                {signedIn
                  ? gt`Change account`
                  : auth?.phase === "failed" || auth?.phase === "cancelled"
                    ? usesCredentials
                      ? gt`Retry connection`
                      : gt`Retry sign-in`
                    : usesCredentials
                      ? gt`Connect`
                      : gt`Sign in`}
              </Button>
            ) : null}
            {!stepsOnly && onAgentScreen && !active && signedIn ? (
              <Menu>
                <MenuTrigger
                  render={
                    <Button
                      type="button"
                      size="icon-sm"
                      variant="ghost-muted"
                      aria-label={gt`${{ agent: agentLabel }} account options on ${{ host: environmentLabel }}`}
                    />
                  }
                >
                  <EllipsisIcon className="size-4" />
                </MenuTrigger>
                <MenuPopup align="end">
                  <MenuItem disabled={disabled || !auth} onClick={startSignIn}>
                    <T>Change account</T>
                  </MenuItem>
                  {canSignOut ? (
                    <MenuItem variant="destructive" disabled={disabled || !auth} onClick={signOut}>
                      <T>Sign out</T>
                    </MenuItem>
                  ) : null}
                </MenuPopup>
              </Menu>
            ) : !stepsOnly && !active && signedIn && canSignOut ? (
              <Button size="sm" variant="ghost" disabled={disabled || !auth} onClick={signOut}>
                <T>Sign out</T>
              </Button>
            ) : null}
          </>
        </div>
      }
    >
      {interaction?.type === "terminal" ||
      interaction?.type === "credentials" ||
      interaction?.type === "deviceCode" ||
      interaction?.type === "code" ||
      (url && (interaction?.type === "browser" ? interaction.acceptsCallback : !interaction)) ||
      error ||
      query.error ? (
        <>
          {interaction?.type === "deviceCode" ? (
            <p className="py-2 text-sm text-muted-foreground">
              <T>
                Enter code{" "}
                <code className="select-all font-mono text-foreground">
                  <Var>{interaction.userCode}</Var>
                </code>{" "}
                in your browser.
              </T>
            </p>
          ) : null}
          {interaction?.type === "terminal" ? (
            <div className="py-2">
              <Suspense
                fallback={
                  <p className="text-xs text-muted-foreground">
                    <T>Loading sign-in terminal…</T>
                  </p>
                }
              >
                <ProviderAuthTerminal
                  key={`${auth?.flowId}:${interaction.id}`}
                  output={interaction.output}
                  outputOffset={interaction.outputOffset}
                  onResponse={(response) => {
                    if (readOnly || !auth?.flowId) return;
                    for (
                      let offset = 0;
                      offset < Math.max(1, response.data.length);
                      offset += 4_096
                    ) {
                      terminalQueue.current.push({
                        instanceId,
                        flowId: auth.flowId,
                        interactionId: interaction.id,
                        response: {
                          ...response,
                          data: response.data.slice(offset, offset + 4_096),
                        },
                      });
                    }
                    if (terminalSending.current) return;
                    terminalSending.current = true;
                    void (async () => {
                      while (terminalQueue.current.length > 0) {
                        const input = terminalQueue.current.shift()!;
                        const result = await respond({ environmentId, input });
                        if (result._tag !== "Success") {
                          terminalQueue.current = [];
                          if (!isAtomCommandInterrupted(result))
                            setError(
                              onAgentScreen
                                ? gt`The sign-in window closed. Start sign-in again.`
                                : gt`The provider sign-in terminal is no longer available.`,
                            );
                          break;
                        }
                      }
                    })()
                      .catch(() => {
                        terminalQueue.current = [];
                        setError(
                          onAgentScreen
                            ? gt`The sign-in window closed. Start sign-in again.`
                            : gt`Could not send input to the provider sign-in terminal.`,
                        );
                      })
                      .finally(() => {
                        terminalSending.current = false;
                      });
                  }}
                />
              </Suspense>
            </div>
          ) : null}
          {interaction?.type === "code" ? (
            <form
              className="grid gap-2 py-2 text-sm leading-normal"
              onSubmit={(event) => {
                event.preventDefault();
                const value = values.code?.trim();
                if (!value) return;
                void send({ type: "code", value }).then((sent) => {
                  if (sent) setDraft({ id: "", values: {} });
                });
              }}
            >
              <label className="grid gap-1">
                {interaction.label}
                <Input
                  size="sm"
                  autoComplete="one-time-code"
                  spellCheck={false}
                  placeholder={interaction.format}
                  value={values.code ?? ""}
                  disabled={disabled}
                  maxLength={4_096}
                  onChange={(event) => updateDraft("code", event.target.value)}
                />
              </label>
              <Button
                type="submit"
                size="sm"
                variant="outline"
                className="w-fit"
                disabled={disabled || !values.code?.trim()}
              >
                <T>Continue</T>
              </Button>
            </form>
          ) : null}
          {interaction?.type === "credentials" ? (
            <form
              className="grid gap-2 py-2 text-sm leading-normal"
              onSubmit={(event) => {
                event.preventDefault();
                void send({ type: "credentials", values }).then((sent) => {
                  if (sent) setDraft({ id: "", values: {} });
                });
              }}
            >
              {interaction.fields.map((field) => (
                <label key={field.name} className="grid gap-1">
                  {field.label}
                  <Input
                    size="sm"
                    type={field.secret ? "password" : "text"}
                    autoComplete="off"
                    value={values[field.name] ?? ""}
                    disabled={disabled}
                    maxLength={16_384}
                    onChange={(event) => updateDraft(field.name, event.target.value)}
                  />
                </label>
              ))}
              <Button
                type="submit"
                size="sm"
                variant="outline"
                className="w-fit"
                disabled={disabled}
              >
                <T>Connect</T>
              </Button>
            </form>
          ) : null}
          {url && (interaction?.type === "browser" ? interaction.acceptsCallback : !interaction) ? (
            <form
              className="grid gap-2 py-2 text-sm leading-normal"
              onSubmit={(event) => {
                event.preventDefault();
                if (!auth?.flowId || !values.callback?.trim()) return;
                void run(() =>
                  complete({
                    environmentId,
                    input: { instanceId, flowId: auth.flowId!, callbackUrl: values.callback! },
                  }),
                ).then((sent) => {
                  if (sent) setDraft({ id: "", values: {} });
                });
              }}
            >
              <label className="grid gap-1">
                {onAgentScreen ? (
                  gt`If the last page does not load, paste its address here.`
                ) : (
                  <T>If the final localhost page does not load, paste its full URL here.</T>
                )}
                <Input
                  size="sm"
                  id={`provider-callback-${instanceId}`}
                  type="url"
                  autoComplete="off"
                  value={values.callback ?? ""}
                  disabled={disabled}
                  maxLength={16_384}
                  onChange={(event) => updateDraft("callback", event.target.value)}
                />
              </label>
              <Button
                type="submit"
                size="sm"
                variant="outline"
                className="w-fit"
                disabled={disabled || !values.callback?.trim()}
              >
                <T>Continue</T>
              </Button>
            </form>
          ) : null}
          {error || query.error ? (
            <p role="alert" className="py-2 text-xs text-destructive">
              {error ?? query.error}
            </p>
          ) : null}
        </>
      ) : null}
    </SettingsRow>
  );
}
