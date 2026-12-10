import {
  fleetHostReasonLabel,
  fleetOperationKindLabel,
} from "@t3tools/client-runtime/contract-labels";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  EnvironmentId,
  PROVIDER_DISPLAY_NAMES,
  ProviderDriverKind,
  type FleetMember,
  type FleetOperation,
  type FleetOperationHost,
  type FleetOperationRequest,
} from "@t3tools/contracts";
import { useNavigation } from "@react-navigation/native";
import { part, plural, useGT, useMessages } from "gt-react-native";
import { useEffect, useRef, useState } from "react";
import { View } from "react-native";

import * as Dialog from "../../components/ui/Dialog";
import { AppText as Text } from "../../components/ui/AppText";
import { ListActionRow } from "../../components/ui/ListActionRow";
import { m } from "../../i18n/messages";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { ownerApproval, ownerApprovalOrReason } from "../connection/ownerApproval";
import { recordFleetOperation, recordFleetOperationStart } from "../observability/roboDiagnostics";
import { SettingsSection } from "./components/SettingsSection";
import { rememberFleetShare } from "./fleetShares";

const failureText = (failure: unknown) =>
  failure instanceof Error ? (errorDisplayMessage(failure, m) ?? failure.message) : null;

/** Starts owner-approved fleet operations on the coordinator and remembers the ones it started. */
export function useFleetOperationStarter(coordinator: EnvironmentId | null) {
  const gt = useGT();
  const start = useAtomCommand(serverEnvironment.startFleetOperation, { reportFailure: false });
  const [started, setStarted] = useState<
    ReadonlyArray<{
      readonly id: string;
      readonly request: FleetOperationRequest;
      readonly via: EnvironmentId;
    }>
  >([]);
  /**
   * Starts a change on `via` (the coordinator by default). Every way it does not start says why
   * on screen; true once the host has taken it.
   */
  async function startOperation(
    request: FleetOperationRequest,
    requestedTargets: ReadonlyArray<EnvironmentId>,
    requestedHosts?: ReadonlyArray<EnvironmentId>,
    via: EnvironmentId | null = coordinator,
    /** Says why it did not start, inline where it was asked; without it, a dialog says so. */
    report?: (reason: string) => void,
  ): Promise<string | false> {
    // A shared sign-in's sending host must be a holder too, or every receiver refuses the copy it
    // seals ("does not match the approved one"): share from apex to three hosts names four.
    const withSender = (list: ReadonlyArray<EnvironmentId>) =>
      request.kind === "credential.propagate" && via !== null && !list.includes(via)
        ? [via, ...list]
        : list;
    const targets = withSender(requestedTargets);
    const hosts = requestedHosts === undefined ? undefined : withSender(requestedHosts);
    const tell = (title: string, reason: string) =>
      report !== undefined ? report(reason) : Dialog.alert(title, reason);
    if (via === null) {
      recordFleetOperationStart(request.kind, "no-host");
      tell(gt`Could not start`, gt`No host is connected.`);
      return false;
    }
    const approval = await ownerApprovalOrReason({
      type: "start",
      coordinator: via,
      request,
      targets,
    });
    if (!("proof" in approval)) {
      recordFleetOperationStart(
        request.kind,
        approval.reason === "no-key" ? "no-approval-key" : "refused",
      );
      if (approval.reason === "no-key") {
        tell(
          gt`Can't approve from this phone`,
          gt`This phone is not set up to approve changes to your hosts. Approve from a device that is already set up, then try again.`,
        );
      } else {
        tell(gt`Could not start`, approval.reason);
      }
      return false;
    }
    const result = await start({
      environmentId: via,
      input: { request, proof: approval.proof, ...(hosts ? { hosts } : {}) },
    });
    if (result._tag === "Success") {
      const id = result.value.id;
      recordFleetOperationStart(request.kind, "started", id);
      if (request.kind === "credential.propagate") {
        void rememberFleetShare({ instanceId: request.instanceId, operationId: id, via });
      }
      setStarted((entries) => [
        { id, request, via },
        ...entries.filter((entry) => entry.id !== id),
      ]);
      return id;
    } else if (!isAtomCommandInterrupted(result)) {
      recordFleetOperationStart(request.kind, "refused");
      tell(
        gt`Could not start`,
        failureText(squashAtomCommandFailure(result)) ?? gt`Your host refused the change.`,
      );
    }
    return false;
  }
  // Newest first; a newer share of an agent's sign-in replaces the card of the one before it.
  const operationIds = started
    .filter(
      (entry, index) =>
        entry.request.kind !== "credential.propagate" ||
        started.findIndex(
          (other) =>
            other.request.kind === "credential.propagate" &&
            other.request.instanceId ===
              (entry.request as { readonly instanceId: string }).instanceId,
        ) === index,
    )
    .map((entry) => entry.id);
  /** The host that runs an operation this device started. */
  const coordinatorOf = (operationId: string) =>
    started.find((entry) => entry.id === operationId)?.via ?? coordinator;
  return { operationIds, startOperation, coordinatorOf };
}

function hostPhaseLabel(
  host: FleetOperationHost,
  sharing: boolean,
  /** The host's own reason, for a host that waits on the person for anything else. */
  reason: string | undefined,
  gt: ReturnType<typeof useGT>,
): string {
  switch (host.phase) {
    case "pending":
      return gt`Waiting`;
    case "running":
      return gt`Working`;
    case "succeeded":
      return gt`Done`;
    case "failed":
      return sharing ? gt`Couldn't share` : gt`Failed`;
    case "skipped":
      return gt`Skipped`;
    case "needs-user":
      return host.interaction?.type === "approval"
        ? gt`Needs your approval`
        : sharing ||
            host.interaction?.type === "sign-in" ||
            host.interaction?.type === "provider-auth"
          ? gt`Needs sign-in`
          : (reason ?? gt`Waiting on you`);
  }
}

/** One operation's progress on each host, with the ask-first and sign-in steps it waits on. */
export function FleetOperationCard({
  coordinator,
  operationId,
  members,
  operations,
  onSettled,
  agentLabel,
  onAgentScreen = false,
}: {
  readonly coordinator: EnvironmentId;
  readonly operationId: string;
  readonly members: ReadonlyArray<FleetMember>;
  /** Lets a host the change did not reach be retried on its own. */
  readonly operations?: ReturnType<typeof useFleetOperationStarter>;
  /** Called once when the change stops running, so the screen can read the fleet again. */
  readonly onSettled?: () => void;
  /** The agent a shared sign-in is for, as its screen names it. */
  readonly agentLabel?: string;
  /** Shown on that agent's own screen, whose Hosts section signs a host in. */
  readonly onAgentScreen?: boolean;
}) {
  const gt = useGT();
  const messages = useMessages();
  const navigation = useNavigation();
  const knownNames = useRef(new Map<string, string>());
  for (const member of members) {
    if (member.name.length > 0) knownNames.current.set(member.environmentId, member.name);
  }
  const operation = useEnvironmentQuery(
    serverEnvironment.fleetOperationState({ environmentId: coordinator, input: { operationId } }),
  ).data as FleetOperation | null | undefined;
  const respond = useAtomCommand(serverEnvironment.respondFleetOperation, {
    reportFailure: false,
  });
  const cancel = useAtomCommand(serverEnvironment.cancelFleetOperation, { reportFailure: false });
  const [pending, setPending] = useState(false);
  const settled = operation !== null && operation !== undefined && operation.phase !== "running";
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- each step the host reports is sent on to Robo Shared Diagnostics
  useEffect(() => {
    if (operation) recordFleetOperation(operation);
  }, [operation]);
  const reported = useRef(false);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the host's operation stream settling is external; the screen re-reads the fleet then
  useEffect(() => {
    if (!settled || reported.current) return;
    reported.current = true;
    onSettled?.();
  }, [settled, onSettled]);
  if (!operation) return null;
  const request = operation.request;
  const name = (environmentId: EnvironmentId) =>
    members.find((member) => member.environmentId === environmentId)?.name ??
    knownNames.current.get(environmentId) ??
    environmentId;
  const hosts = Object.entries(operation.hosts).map(
    ([id, host]) => [EnvironmentId.make(id), host] as const,
  );

  async function answer(environmentId: EnvironmentId, interactionId: string, approved: boolean) {
    const response = { type: "approval" as const, approved };
    const proof = approved
      ? await ownerApproval({
          type: "respond",
          coordinator,
          operationId,
          request,
          interactionId,
          response,
          targets: hosts.map(([id]) => id),
        })
      : null;
    if (approved && proof === null) {
      Dialog.alert(
        gt`Can't approve from this phone`,
        gt`This phone is not set up to approve changes to your hosts. Approve from a device that is already set up, then try again.`,
      );
      return;
    }
    setPending(true);
    const result = await respond({
      environmentId: coordinator,
      input: { operationId, environmentId, interactionId, response, ...(proof ? { proof } : {}) },
    });
    setPending(false);
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      Dialog.alert(
        gt`Could not send your answer`,
        failureText(squashAtomCommandFailure(result)) ?? gt`The host refused it.`,
      );
    }
  }

  const agentOf = (instanceId: string) =>
    PROVIDER_DISPLAY_NAMES[ProviderDriverKind.make(instanceId)] ?? instanceId;
  const title =
    request.kind === "credential.propagate"
      ? gt`Sharing ${{ agent: agentLabel ?? agentOf(request.instanceId) }} sign-in`
      : request.kind === "host.remove"
        ? gt`Removing ${{ host: name(request.environmentId) }}`
        : request.kind === "host.add"
          ? gt`Adding a host`
          : request.kind === "policy.change"
            ? gt`Changing how updates roll out`
            : fleetOperationKindLabel(operation.kind, messages);
  const succeeded = hosts.filter(([, host]) => host.phase === "succeeded").length;
  // A host that failed without saying why did not answer; one that refused gives its reason below.
  const unanswered = hosts
    .filter(([, host]) => host.phase === "failed" && host.reason === undefined)
    .map(([id]) => name(id));
  const others = hosts.filter(([id]) => id !== coordinator);
  const summary =
    request.kind !== "credential.propagate" || !settled
      ? null
      : succeeded === hosts.length
        ? others.length === 1
          ? gt`${{ host: name(others[0]![0]) }} is signed in.`
          : gt`Signed in on ${plural(
              { count: succeeded },
              { "=1": "1 host", other: part`${{ count: succeeded }} hosts` },
            )}.`
        : unanswered.length > 0
          ? gt`Signed in on ${{ succeeded }} of ${{ count: hosts.length }} hosts. ${{ hosts: unanswered.join(", ") }} did not answer.`
          : gt`Signed in on ${{ succeeded }} of ${{ count: hosts.length }} hosts.`;
  const retry = (environmentId: EnvironmentId) => {
    if (operations === undefined || request.kind !== "credential.propagate") return;
    // A fresh grant for the coordinator and this host; the others keep the one they took.
    const { instanceId, methodId, mode } = request;
    const targets = [coordinator, environmentId];
    void operations.startOperation(
      { kind: "credential.propagate", instanceId, methodId, ...(mode ? { mode } : {}) },
      targets,
      targets,
      coordinator,
    );
  };

  return (
    <SettingsSection title={title}>
      {summary ? <Text className="px-4 pt-3 text-sm text-foreground">{summary}</Text> : null}
      {hosts.map(([environmentId, host]) => {
        const interaction = host.interaction;
        // A host the shared sign-in could not reach signs in on its own.
        const signInHere =
          operation.kind === "credential.propagate" &&
          interaction === undefined &&
          (host.phase === "failed" || host.phase === "needs-user" || host.phase === "skipped");
        const detail = host.reason ? fleetHostReasonLabel(host.reason, messages) : host.detail;
        const phase = hostPhaseLabel(host, operation.kind === "credential.propagate", detail, gt);
        return (
          <View key={environmentId} className="gap-1 px-4 py-3">
            <Text className="text-base text-foreground">{`${name(environmentId)} · ${phase}`}</Text>
            {detail && detail !== phase ? (
              <Text className="text-sm text-foreground-muted">{detail}</Text>
            ) : null}
            {interaction?.type === "approval" ? (
              <>
                <Text selectable className="text-sm text-foreground">
                  {interaction.summary}
                </Text>
                {interaction.revision ? (
                  <Text selectable className="text-sm text-foreground-muted">
                    {gt`Revision ${{ revision: interaction.revision }}`}
                  </Text>
                ) : null}
                <Text className="text-sm text-foreground-muted">
                  {gt`Applies to ${{
                    hosts: (interaction.hosts ?? hosts.map(([id]) => id)).map(name).join(", "),
                  }}`}
                </Text>
                <ListActionRow
                  icon="checkmark.circle"
                  label={gt`Approve`}
                  disabled={pending}
                  onPress={() => void answer(environmentId, interaction.id, true)}
                />
                <ListActionRow
                  icon="xmark.circle.fill"
                  label={gt`Decline`}
                  tone="danger"
                  disabled={pending}
                  onPress={() => void answer(environmentId, interaction.id, false)}
                />
              </>
            ) : signInHere ||
              interaction?.type === "sign-in" ||
              interaction?.type === "provider-auth" ? (
              <>
                {signInHere && operations !== undefined && host.phase === "failed" ? (
                  <ListActionRow
                    icon="arrow.clockwise"
                    label={gt`Retry ${{ host: name(environmentId) }}`}
                    onPress={() => retry(environmentId)}
                  />
                ) : null}
                {signInHere ? null : onAgentScreen ? (
                  <Text className="text-sm text-foreground-muted">
                    {gt`Sign in on ${{ host: name(environmentId) }} under Hosts below.`}
                  </Text>
                ) : (
                  <ListActionRow
                    icon="person.crop.circle"
                    label={gt`Sign in on ${{ host: name(environmentId) }}`}
                    onPress={() =>
                      "instanceId" in request && request.instanceId !== undefined
                        ? navigation.navigate("SettingsAgentDetail", {
                            agentKey: request.instanceId,
                          })
                        : navigation.navigate("SettingsProviderAccounts")
                    }
                  />
                )}
              </>
            ) : null}
          </View>
        );
      })}
      {operation.phase === "running" ? (
        <ListActionRow
          icon="stop.fill"
          label={gt`Cancel`}
          tone="danger"
          disabled={pending}
          onPress={() => void cancel({ environmentId: coordinator, input: { operationId } })}
        />
      ) : null}
    </SettingsSection>
  );
}
