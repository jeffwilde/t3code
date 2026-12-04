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
  type FleetMember,
  type FleetOperation,
  type FleetOperationHost,
  type FleetOperationRequest,
} from "@t3tools/contracts";
import { useNavigation } from "@react-navigation/native";
import { useGT, useMessages } from "gt-react-native";
import { useState } from "react";
import { View } from "react-native";

import * as Dialog from "../../components/ui/Dialog";
import { AppText as Text } from "../../components/ui/AppText";
import { ListActionRow } from "../../components/ui/ListActionRow";
import { m } from "../../i18n/messages";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { ownerApproval } from "../connection/ownerApproval";
import { SettingsSection } from "./components/SettingsSection";

const failureText = (failure: unknown) =>
  failure instanceof Error ? (errorDisplayMessage(failure, m) ?? failure.message) : null;

/** Starts owner-approved fleet operations on the coordinator and remembers the ones it started. */
export function useFleetOperationStarter(coordinator: EnvironmentId | null) {
  const gt = useGT();
  const start = useAtomCommand(serverEnvironment.startFleetOperation, { reportFailure: false });
  const [operationIds, setOperationIds] = useState<ReadonlyArray<string>>([]);
  async function startOperation(
    request: FleetOperationRequest,
    targets: ReadonlyArray<EnvironmentId>,
    hosts?: ReadonlyArray<EnvironmentId>,
  ) {
    if (coordinator === null) return;
    const proof = await ownerApproval({ type: "start", coordinator, request, targets });
    if (proof === null) {
      Dialog.alert(gt`Not approved`, gt`This device cannot approve fleet changes yet.`);
      return;
    }
    const result = await start({
      environmentId: coordinator,
      input: { request, proof, ...(hosts ? { hosts } : {}) },
    });
    if (result._tag === "Success") {
      setOperationIds((ids) => [result.value.id, ...ids.filter((id) => id !== result.value.id)]);
    } else if (!isAtomCommandInterrupted(result)) {
      Dialog.alert(
        gt`Could not start the change`,
        failureText(squashAtomCommandFailure(result)) ?? gt`The host refused it.`,
      );
    }
  }
  return { operationIds, startOperation };
}

function hostPhaseLabel(host: FleetOperationHost, gt: ReturnType<typeof useGT>): string {
  switch (host.phase) {
    case "pending":
      return gt`Waiting`;
    case "running":
      return gt`Working`;
    case "succeeded":
      return gt`Done`;
    case "failed":
      return gt`Failed`;
    case "skipped":
      return gt`Skipped`;
    case "needs-user":
      return host.interaction?.type === "approval" ? gt`Needs your approval` : gt`Needs you`;
  }
}

/** One operation's progress on each host, with the ask-first and sign-in steps it waits on. */
export function FleetOperationCard({
  coordinator,
  operationId,
  members,
}: {
  readonly coordinator: EnvironmentId;
  readonly operationId: string;
  readonly members: ReadonlyArray<FleetMember>;
}) {
  const gt = useGT();
  const messages = useMessages();
  const navigation = useNavigation();
  const operation = useEnvironmentQuery(
    serverEnvironment.fleetOperationState({ environmentId: coordinator, input: { operationId } }),
  ).data as FleetOperation | null | undefined;
  const respond = useAtomCommand(serverEnvironment.respondFleetOperation, {
    reportFailure: false,
  });
  const cancel = useAtomCommand(serverEnvironment.cancelFleetOperation, { reportFailure: false });
  const [pending, setPending] = useState(false);
  if (!operation) return null;
  const request = operation.request;
  const name = (environmentId: EnvironmentId) =>
    members.find((member) => member.environmentId === environmentId)?.name ?? environmentId;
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
      Dialog.alert(gt`Not approved`, gt`This device cannot approve fleet changes yet.`);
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

  return (
    <SettingsSection title={fleetOperationKindLabel(operation.kind, messages)}>
      {hosts.map(([environmentId, host]) => {
        const interaction = host.interaction;
        // A host the shared sign-in could not reach signs in on its own.
        const signInHere =
          operation.kind === "credential.propagate" &&
          interaction === undefined &&
          (host.phase === "failed" || host.phase === "needs-user" || host.phase === "skipped");
        const detail = host.reason ? fleetHostReasonLabel(host.reason, messages) : host.detail;
        return (
          <View key={environmentId} className="gap-1 px-4 py-3">
            <Text className="text-base text-foreground">
              {`${name(environmentId)} · ${hostPhaseLabel(host, gt)}`}
            </Text>
            {detail ? <Text className="text-sm text-foreground-muted">{detail}</Text> : null}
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
              <ListActionRow
                icon="person.crop.circle"
                label={gt`Sign in on ${{ host: name(environmentId) }}`}
                onPress={() => navigation.navigate("SettingsProviderAccounts")}
              />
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
