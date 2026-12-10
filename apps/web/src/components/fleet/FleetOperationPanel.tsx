import type {
  EnvironmentId,
  FleetError,
  FleetMember,
  FleetOperation,
  FleetOperationHostReason,
  FleetOperationInteraction,
  ProviderAuthResponse,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import { T, useGT } from "gt-react";
import { useRef, useState } from "react";

import { Button } from "../ui/button";
import { FleetAuthStep } from "./FleetAuthStep";
import { useFleetClient, type FleetClient } from "./fleetClient";
import { approvalHosts, operationHostRows, type HostRowStatus } from "./fleetOperation.logic";
import { operationModel, startFleetOperation } from "./fleetModels";
import { runFleet, useFleetAtom } from "./fleetRun";
import { FleetSignInPanel } from "./FleetSignInPanel";

/** One fleet operation as its coordinator reports it, with a row per host and what each needs. */
export function FleetOperationPanel({
  coordinator,
  operationId,
  members,
  providerLabel,
  title,
}: {
  readonly coordinator: EnvironmentId;
  readonly operationId: string;
  readonly members: ReadonlyArray<FleetMember>;
  /** Names the provider in per-host sign-in rows. */
  readonly providerLabel?: string;
  /** What the change does, in a plain sentence: "Sharing Claude sign-in". */
  readonly title?: string;
}) {
  const client = useFleetClient();
  if (client === null) return null;
  return (
    <OperationWithClient
      client={client}
      coordinator={coordinator}
      operationId={operationId}
      members={members}
      providerLabel={providerLabel}
      title={title}
    />
  );
}

function OperationWithClient({
  client,
  coordinator,
  operationId,
  members,
  providerLabel,
  title,
}: {
  readonly client: FleetClient;
  readonly coordinator: EnvironmentId;
  readonly operationId: string;
  readonly members: ReadonlyArray<FleetMember>;
  readonly providerLabel: string | undefined;
  readonly title: string | undefined;
}) {
  const gt = useGT();
  const { operation: model, state: stateAtom } = operationModel(client, coordinator, operationId);
  const { value: operation, error: streamError } = useFleetAtom(stateAtom);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const knownNames = useRef(new Map<string, string>());
  for (const member of members) {
    if (member.name.length > 0) knownNames.current.set(member.environmentId, member.name);
  }

  if (operation === null) {
    return streamError ? (
      <p role="alert" className="text-xs text-destructive">
        {streamError}
      </p>
    ) : null;
  }

  const act = async (effect: Effect.Effect<FleetOperation, FleetError>) => {
    if (pending) return;
    setPending(true);
    setError(null);
    const result = await runFleet(effect);
    setPending(false);
    if (!result.ok) setError(result.message ?? gt`That did not go through. Try again.`);
  };

  const answerSignIn =
    (environmentId: EnvironmentId, interactionId: string) => (response: ProviderAuthResponse) => {
      client.reserveTab?.();
      void act(model.respond(environmentId, interactionId, { type: "provider-auth", response }));
    };

  // Approving signs exactly this change for exactly these hosts; declining needs no signature.
  const answerApproval = (
    environmentId: EnvironmentId,
    interaction: Extract<FleetOperationInteraction, { type: "approval" }>,
    approved: boolean,
  ) => {
    const input = {
      operationId,
      environmentId,
      interactionId: interaction.id,
      response: { type: "approval" as const, approved },
    };
    void act(
      approved
        ? client
            .approve(operation.request, approvalHosts(operation, interaction), operation.id)
            .pipe(
              Effect.flatMap((proof) =>
                client.rpc.respondOperation(coordinator, { ...input, proof }),
              ),
            )
        : client.rpc.respondOperation(coordinator, input),
    );
  };

  const rows = operationHostRows(operation, members, knownNames.current);
  const nameOf = (environmentId: EnvironmentId) =>
    members.find((member) => member.environmentId === environmentId)?.name ??
    knownNames.current.get(environmentId) ??
    environmentId;

  return (
    <section className="grid gap-2" aria-label={title ?? gt`Fleet change`}>
      {title ? <h3 className="text-sm font-medium text-foreground">{title}</h3> : null}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p role="status" className="text-sm text-foreground">
          {operation.phase === "running"
            ? gt`In progress`
            : operation.phase === "succeeded"
              ? gt`Done on every host`
              : operation.phase === "partial"
                ? gt`Done on some hosts`
                : operation.phase === "failed"
                  ? gt`Did not finish`
                  : gt`Cancelled`}
        </p>
        {operation.phase === "running" ? (
          <Button
            size="sm"
            variant="ghost-muted"
            disabled={pending}
            onClick={() => void act(model.cancel)}
          >
            <T>Cancel</T>
          </Button>
        ) : null}
      </div>
      <ul className="grid gap-2">
        {rows.map((row) => (
          <li
            key={row.environmentId}
            className="grid gap-2 rounded-lg border border-border/70 px-3 py-2"
          >
            <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
              <span className="min-w-0 truncate text-foreground">{row.name}</span>
              <span className="text-xs text-muted-foreground" data-host-status={row.status}>
                <HostStatus
                  status={row.status}
                  detail={row.detail}
                  reason={row.reason}
                  sharing={operation.request.kind === "credential.propagate"}
                />
              </span>
            </div>
            {operation.request.kind === "credential.propagate" &&
            row.status === "failed" &&
            row.interaction === undefined ? (
              <Button
                size="sm"
                variant="outline"
                disabled={pending}
                onClick={() => {
                  const request = operation.request;
                  if (request.kind !== "credential.propagate") return;
                  const targets = [coordinator, row.environmentId];
                  void act(
                    startFleetOperation(
                      client,
                      coordinator,
                      {
                        kind: "credential.propagate",
                        instanceId: request.instanceId,
                        methodId: request.methodId,
                        ...(request.mode === undefined ? {} : { mode: request.mode }),
                        ...(request.credentialId === undefined
                          ? {}
                          : { credentialId: request.credentialId }),
                      },
                      targets,
                    ),
                  );
                }}
              >
                {gt`Retry ${{ host: row.name }}`}
              </Button>
            ) : null}
            {row.interaction?.type === "approval" ? (
              <AskFirstCard
                summary={row.interaction.summary}
                revision={row.interaction.revision}
                hosts={approvalHosts(operation, row.interaction).map(nameOf)}
                disabled={pending}
                onAnswer={(approved) =>
                  row.interaction?.type === "approval" &&
                  answerApproval(row.environmentId, row.interaction, approved)
                }
              />
            ) : row.interaction?.type === "provider-auth" ? (
              <FleetAuthStep
                interaction={row.interaction.interaction}
                capture={false}
                pasteCallback={false}
                disabled={pending}
                onOpen={(url) => {
                  client.reserveTab?.();
                  void runFleet(client.platform.openUrl(url));
                }}
                onRespond={answerSignIn(row.environmentId, row.interaction.id)}
                onCallback={() => undefined}
              />
            ) : row.interaction?.type === "sign-in" ? (
              <FleetSignInPanel
                environmentId={row.environmentId}
                instanceId={row.interaction.instanceId}
                providerLabel={providerLabel ?? row.interaction.instanceId}
                hostLabel={row.name}
              />
            ) : null}
          </li>
        ))}
      </ul>
      {error ? (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      ) : null}
    </section>
  );
}

function HostStatus({
  status,
  detail,
  reason,
  sharing,
}: {
  readonly status: HostRowStatus;
  readonly detail: string | undefined;
  readonly reason: FleetOperationHostReason | undefined;
  readonly sharing: boolean;
}) {
  const gt = useGT();
  const why = reason === undefined ? detail : reasonText(gt, reason);
  switch (status) {
    case "signed-in":
      return gt`Signed in`;
    case "done":
      return gt`Done`;
    case "waiting":
      return gt`Waiting`;
    case "receiving":
      return gt`Receiving…`;
    case "signing-in":
      return gt`Signing in…`;
    case "working":
      return detail ?? gt`Working…`;
    case "needs-sign-in":
      return gt`Needs sign-in`;
    case "needs-approval":
      return gt`Waiting for your approval`;
    case "needs-you":
      return gt`Waiting for you`;
    case "failed":
      if (sharing) {
        return why ? (
          <>
            {gt`Couldn't share`}
            {": "}
            {why}
          </>
        ) : (
          gt`Couldn't share`
        );
      }
      return why ? gt`Failed: ${{ reason: why }}` : gt`Failed`;
    case "skipped":
      return why ? gt`Skipped: ${{ reason: why }}` : gt`Skipped`;
  }
}

function reasonText(gt: ReturnType<typeof useGT>, reason: FleetOperationHostReason): string {
  switch (reason) {
    case "unknown-approver":
    case "insufficient-scope":
      return gt`this device is not set up to approve changes on this host`;
    case "expired":
      return gt`the approval expired before this host applied it`;
    case "superseded":
      return gt`a newer change replaced this one`;
    case "identity-changed":
      return gt`this host changed since it was added`;
    case "credential-locked-by-policy":
      return gt`this host's configuration does not allow shared sign-ins`;
  }
}

/** Ask-first: the exact change and the hosts it goes to, before anything is applied. */
function AskFirstCard({
  summary,
  revision,
  hosts,
  disabled,
  onAnswer,
}: {
  readonly summary: string;
  readonly revision: string | undefined;
  readonly hosts: ReadonlyArray<string>;
  readonly disabled: boolean;
  readonly onAnswer: (approved: boolean) => void;
}) {
  const gt = useGT();
  return (
    <div
      className="grid gap-2 rounded-md bg-muted/40 p-2 text-sm"
      role="group"
      aria-label={gt`Approve change`}
    >
      <p className="text-foreground">{summary}</p>
      {revision ? (
        <p className="text-xs text-muted-foreground">
          {gt`Revision ${{ revision: revision.slice(0, 12) }}`}
        </p>
      ) : null}
      <p className="text-xs text-muted-foreground">{gt`Hosts: ${{ hosts: hosts.join(", ") }}`}</p>
      <div className="flex flex-wrap gap-1.5">
        <Button size="sm" variant="outline" disabled={disabled} onClick={() => onAnswer(true)}>
          <T>Approve</T>
        </Button>
        <Button size="sm" variant="ghost-muted" disabled={disabled} onClick={() => onAnswer(false)}>
          <T>Decline</T>
        </Button>
      </div>
    </div>
  );
}
