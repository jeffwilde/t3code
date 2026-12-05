import { shareButtonLabel, signInCardText } from "@t3tools/client-runtime/fleet";
import type { ProviderInstanceId } from "@t3tools/contracts";
import { useGT, useLocale, useMessages } from "gt-react-native";
import { useEffect, useEffectEvent, useState } from "react";
import { View } from "react-native";

import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { AppText as Text, AppTextInput as TextInput } from "../../components/ui/AppText";
import { ControlPill } from "../../components/ui/ControlPill";
import { ListActionRow } from "../../components/ui/ListActionRow";
import { Menu } from "../../components/ui/Menu";
import { tryOpenExternalUrl } from "../../lib/openExternalUrl";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { copyTextWithHaptic } from "../../lib/copyTextWithHaptic";
import type { AgentSignIn } from "./agentSignIn";
import { SettingsSection } from "./components/SettingsSection";
import { takeSignInPageAutoOpen } from "./signInPageAutoOpen";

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

  return (
    <SettingsSection title={gt`Sign-in`}>
      <View className="flex-row items-center gap-3 px-4 pt-3 pb-2">
        <Text className="flex-1 text-sm text-foreground">{sentence}</Text>
        {card.kind === "all" && stage.kind === "rest" ? (
          <Menu
            accessible
            accessibilityRole="button"
            accessibilityLabel={gt`${{ agent }} sign-in options`}
            actions={[
              { id: "again", title: gt`Sign in again`, image: "person.crop.circle" },
              {
                id: "signOut",
                title: gt`Sign out everywhere`,
                image: "rectangle.portrait.and.arrow.right",
                attributes: { destructive: true },
              },
            ]}
            onPressAction={({ nativeEvent }) => {
              if (nativeEvent.event === "again") void signIn.signIn();
              else if (nativeEvent.event === "signOut") onSignOutEverywhere();
            }}
          >
            <ControlPill icon="ellipsis" accessibilityLabel={gt`${{ agent }} sign-in options`} />
          </Menu>
        ) : null}
      </View>
      {stage.kind === "flow" && instanceId !== undefined ? (
        <SignInSteps agent={agent} signIn={signIn} stage={stage} instanceId={instanceId} />
      ) : stage.kind === "abandoned" ? (
        <ListActionRow
          icon="arrow.clockwise"
          label={gt`Try again`}
          onPress={() => void signIn.signIn()}
        />
      ) : stage.kind === "partial" ? (
        <ListActionRow
          icon="person.2"
          label={shareButtonLabel(stage.missing, messages)}
          onPress={() => {
            signIn.dismiss();
            void signIn.shareToMissing();
          }}
        />
      ) : stage.kind === "sharing" ? null : card.kind === "none" ? (
        <ListActionRow
          icon="person.crop.circle"
          label={gt({ context: "button" })`Sign in`}
          onPress={() => void signIn.signIn()}
        />
      ) : card.kind === "some" ? (
        <ListActionRow
          icon="person.2"
          label={
            signIn.shareRunning
              ? gt`Sharing to ${{ hosts: missing.length === 1 ? missing[0]! : `${missing.length} hosts` }}…`
              : shareButtonLabel(missing, messages)
          }
          loading={signIn.shareRunning}
          onPress={() => void signIn.shareToMissing()}
        />
      ) : null}
      {signIn.shareFailure !== null ? (
        <Text className="px-4 pb-3 text-sm text-danger-foreground">{signIn.shareFailure}</Text>
      ) : null}
    </SettingsSection>
  );
}

/** The steps of a sign-in this phone started, in the card. The code stays in its field. */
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
  const respond = useAtomCommand(serverEnvironment.respondProviderAuth, { reportFailure: false });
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
  const openPage = () => {
    if (page === undefined) return;
    void tryOpenExternalUrl(page, "provider-auth").then((opened) => {
      if (!opened) setError(gt`Could not open the sign-in page.`);
    });
  };
  const openOnce = useEffectEvent(() => openPage());
  const kind = interaction?.type;
  const flow = state.flowId;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the page of a sign-in this phone started opens once by itself
  useEffect(() => {
    if (page !== undefined && kind === "browser" && takeSignInPageAutoOpen(flow)) openOnce();
  }, [page, kind, flow]);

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
      <View className="flex-row items-center gap-3 px-4 pb-3">
        <AppActivityIndicator size="small" />
        <Text className="text-sm text-foreground-muted">{gt`Starting sign-in…`}</Text>
      </View>
    );
  }
  // The code interaction carries the host's reason when a code was refused.
  const refused = interaction?.type === "code" && state.message ? state.message : null;
  return (
    <View className="gap-2 px-4 pb-3">
      {page !== undefined ? (
        <ControlPill variant="pill" label={gt`Open sign-in page`} onPress={openPage} />
      ) : null}
      {interaction?.type === "deviceCode" ? (
        <View className="flex-row items-center gap-3">
          <Text selectable className="flex-1 text-base text-foreground">
            {interaction.userCode}
          </Text>
          <ControlPill
            label={gt`Copy code`}
            onPress={() => copyTextWithHaptic(interaction.userCode)}
          />
        </View>
      ) : null}
      {interaction?.type === "code" || checking ? (
        <>
          <TextInput
            accessibilityLabel={gt`Code from the sign-in page`}
            className="rounded-lg border border-border-subtle px-3 py-2 text-base text-foreground"
            placeholderTextColorClassName="accent-foreground-muted"
            placeholder={gt`Paste the code from the ${{ agent }} sign-in page`}
            autoCapitalize="none"
            autoCorrect={false}
            editable={!checking}
            maxLength={4_096}
            value={code}
            onChangeText={setCode}
          />
          {refused !== null ? (
            <Text className="text-sm text-danger-foreground">{refused}</Text>
          ) : null}
          <View className="flex-row gap-2">
            {checking ? (
              <View className="flex-row items-center gap-2">
                <AppActivityIndicator size="small" />
                <Text className="text-sm text-foreground-muted">{gt`Checking code…`}</Text>
              </View>
            ) : (
              <>
                <ControlPill
                  variant="pill"
                  label={gt`Continue`}
                  disabled={!code.trim()}
                  onPress={() => void send()}
                />
                <ControlPill label={gt`Cancel`} onPress={signIn.cancel} />
              </>
            )}
          </View>
        </>
      ) : (
        <ControlPill label={gt`Cancel`} onPress={signIn.cancel} />
      )}
      {error !== null ? <Text className="text-sm text-danger-foreground">{error}</Text> : null}
    </View>
  );
}
