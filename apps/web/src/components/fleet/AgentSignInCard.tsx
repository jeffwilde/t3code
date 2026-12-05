import { shareButtonLabel, signInCardText } from "@t3tools/client-runtime/fleet";
import type { ProviderInstanceId } from "@t3tools/contracts";
import { EllipsisIcon } from "lucide-react";
import { useGT, useLocale, useMessages } from "gt-react";
import { useState } from "react";

import { ensureLocalApi } from "../../localApi";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { SettingsRow, SettingsSection } from "../settings/settingsLayout";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { Spinner } from "../ui/spinner";
import type { AgentSignIn } from "./useAgentSignIn";

/** Opens a sign-in page outside the app; false when it could not. */
async function openPage(url: string): Promise<boolean> {
  if (!/^https:\/\//.test(url)) return false;
  try {
    if (window.desktopBridge) await ensureLocalApi().shell.openExternal(url);
    else window.open(url, "_blank", "noopener");
    return true;
  } catch {
    return false;
  }
}

/**
 * The agent's one Sign-in card. It keeps its place; a sign-in in progress expands it in place,
 * and a share's progress shows in the Hosts rows below it. Every failure is said here.
 */
export function AgentSignInCard({
  agent,
  instanceId,
  signIn,
  onSignOutEverywhere,
}: {
  readonly agent: string;
  readonly instanceId: ProviderInstanceId | undefined;
  readonly signIn: AgentSignIn;
  readonly onSignOutEverywhere: () => void;
}) {
  const gt = useGT();
  const locale = useLocale();
  const messages = useMessages();
  const { card, stage } = signIn;
  const sentence =
    stage.kind === "sharing"
      ? gt`Signed in. Sharing to ${{ count: stage.total }} hosts…`
      : stage.kind === "abandoned"
        ? gt`Sign-in didn't finish. Nothing was shared.`
        : stage.kind === "partial"
          ? gt`Signed in on ${{ signedIn: card.total - stage.missing.length }} of ${{ count: card.total }} hosts. Couldn't share to ${{ hosts: stage.missing.join(", ") }}.`
          : signInCardText(card, { locale }, messages);
  const missing = card.kind === "some" ? card.missing : [];
  const button =
    stage.kind === "abandoned" ? (
      <Button size="sm" variant="outline" onClick={() => void signIn.signIn()}>
        {gt`Try again`}
      </Button>
    ) : stage.kind === "partial" ? (
      <Button
        size="sm"
        onClick={() => {
          signIn.dismiss();
          void signIn.shareToMissing();
        }}
      >
        {shareButtonLabel(stage.missing, messages)}
      </Button>
    ) : stage.kind === "sharing" || stage.kind === "flow" ? null : card.kind === "none" ? (
      <Button size="sm" onClick={() => void signIn.signIn()}>
        {gt({ context: "button" })`Sign in`}
      </Button>
    ) : card.kind === "some" ? (
      <Button size="sm" disabled={signIn.shareRunning} onClick={() => void signIn.shareToMissing()}>
        {signIn.shareRunning
          ? gt`Sharing to ${{ hosts: missing.length === 1 ? missing[0]! : `${missing.length} hosts` }}…`
          : shareButtonLabel(missing, messages)}
      </Button>
    ) : card.kind === "all" && stage.kind === "rest" ? (
      <Menu>
        <MenuTrigger
          render={
            <Button
              type="button"
              size="icon-sm"
              variant="ghost-muted"
              aria-label={gt`${{ agent }} sign-in options`}
            />
          }
        >
          <EllipsisIcon className="size-4" />
        </MenuTrigger>
        <MenuPopup align="end">
          <MenuItem onClick={() => void signIn.signIn()}>{gt`Sign in again`}</MenuItem>
          <MenuItem variant="destructive" onClick={onSignOutEverywhere}>
            {gt`Sign out everywhere`}
          </MenuItem>
        </MenuPopup>
      </Menu>
    ) : null;
  return (
    <SettingsSection id="agent-sign-in" title={gt`Sign-in`}>
      <SettingsRow
        title={sentence}
        status={
          signIn.shareFailure !== null ? (
            <p role="alert" className="text-destructive">
              {signIn.shareFailure}
            </p>
          ) : undefined
        }
        control={button}
      >
        {stage.kind === "flow" && instanceId !== undefined ? (
          <SignInSteps agent={agent} signIn={signIn} stage={stage} instanceId={instanceId} />
        ) : null}
      </SettingsRow>
    </SettingsSection>
  );
}

/** The steps of a sign-in this app started, in the card. The code stays in its field. */
function SignInSteps({
  agent,
  signIn,
  stage,
  instanceId,
}: {
  readonly agent: string;
  readonly signIn: AgentSignIn;
  readonly stage: Extract<AgentSignIn["stage"], { kind: "flow" }>;
  readonly instanceId: ProviderInstanceId;
}) {
  const gt = useGT();
  const respond = useAtomCommand(serverEnvironment.respondProviderAuth, {
    reportFailure: false,
    reportDefect: false,
  });
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const { state, host } = stage;
  const interaction = state.interaction;
  const page =
    interaction?.type === "browser" || interaction?.type === "deviceCode"
      ? interaction.url
      : interaction?.type === "code"
        ? (interaction.url ?? state.authorizationUrl ?? undefined)
        : (state.authorizationUrl ?? undefined);
  const checking = state.phase === "verifying";
  // Browsers block a tab opened without a click, so the page opens from its button.
  const open = () => {
    if (page === undefined) return;
    void openPage(page).then((opened) => {
      if (!opened) setError(gt`Could not open the sign-in page.`);
    });
  };

  const send = async () => {
    if (!state.flowId || interaction?.type !== "code" || !code.trim()) return;
    setError(null);
    const result = await respond({
      environmentId: host,
      input: {
        instanceId,
        flowId: state.flowId,
        interactionId: interaction.id,
        response: { type: "code", value: code.trim() },
      },
    });
    if (result._tag !== "Success") setError(gt`The host prompt is no longer available.`);
  };

  if (state.phase === "starting" || (state.phase === "waiting" && interaction === null)) {
    return (
      <p className="flex items-center gap-2 py-2 text-sm text-muted-foreground">
        <Spinner className="size-4" />
        {gt`Starting sign-in…`}
      </p>
    );
  }
  // The code interaction carries the host's reason when a code was refused.
  const refused = interaction?.type === "code" && state.message ? state.message : null;
  return (
    <div className="flex flex-col gap-2 py-2">
      {page !== undefined ? (
        <Button size="sm" className="w-fit" onClick={open}>
          {gt`Open sign-in page`}
        </Button>
      ) : null}
      {interaction?.type === "deviceCode" ? (
        <p className="flex items-center gap-2 font-mono text-sm select-text">
          {interaction.userCode}
          <Button
            size="sm"
            variant="ghost-muted"
            onClick={() => void navigator.clipboard?.writeText(interaction.userCode)}
          >
            {gt`Copy code`}
          </Button>
        </p>
      ) : null}
      {interaction?.type === "code" || checking ? (
        <>
          <Input
            aria-label={gt`Code from the sign-in page`}
            placeholder={gt`Paste the code from the ${{ agent }} sign-in page`}
            autoComplete="off"
            spellCheck={false}
            disabled={checking}
            maxLength={4_096}
            value={code}
            onChange={(event) => setCode(event.target.value)}
          />
          {refused !== null ? (
            <p role="alert" className="text-sm text-destructive">
              {refused}
            </p>
          ) : null}
          <div className="flex items-center gap-2">
            {checking ? (
              <p className="flex items-center gap-2 text-sm text-muted-foreground">
                <Spinner className="size-4" />
                {gt`Checking code…`}
              </p>
            ) : (
              <>
                <Button size="sm" disabled={!code.trim()} onClick={() => void send()}>
                  {gt`Continue`}
                </Button>
                <Button size="sm" variant="ghost-muted" onClick={signIn.cancel}>
                  {gt`Cancel`}
                </Button>
              </>
            )}
          </div>
        </>
      ) : (
        <Button size="sm" variant="ghost-muted" className="w-fit" onClick={signIn.cancel}>
          {gt`Cancel`}
        </Button>
      )}
      {error !== null ? (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      ) : null}
    </div>
  );
}
