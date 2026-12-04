import {
  fleetAttention,
  fleetAttentionCopy,
  type FleetAttentionItem,
} from "@t3tools/client-runtime/fleet";
import { useNavigate } from "@tanstack/react-router";
import * as Effect from "effect/Effect";
import { part, plural, T, useGT, useLocale, useMessages } from "gt-react";
import { useState } from "react";

import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { ProviderInstanceIcon } from "../chat/ProviderInstanceIcon";
import { SettingsRow, SettingsSection } from "../settings/settingsLayout";
import { Button } from "../ui/button";
import { runFleet } from "./fleetRun";
import { APP_INTERACTION_KINDS, useAgentFleetSignIn } from "./useAgentFleetSignIn";
import { useFleet, type Fleet } from "./useFleet";
import type { FleetOperations } from "./useFleetOperations";

/** How many agent problems the fleet has; the Agents entry in Settings shows it as a badge. */
/** How many agent problems the fleet has, on the Agents entry in Settings; nothing when none. */
export function FleetAttentionBadge() {
  const gt = useGT();
  const fleet = useFleet();
  const count = fleet.view === null ? 0 : fleetAttention(fleet.view).length;
  if (count === 0) return null;
  return (
    <span
      className="ms-auto rounded-full bg-destructive px-1.5 text-[10px] leading-4 font-medium text-white tabular-nums"
      aria-label={gt`${plural({ count }, { one: part`${{ count }} item needs attention`, other: part`${{ count }} items need attention` })}`}
    >
      {count}
    </span>
  );
}

/** What is wrong with the fleet's agents: one row per agent and problem, absent when all is well. */
export function FleetAttentionSection({
  fleet,
  operations,
}: {
  readonly fleet: Fleet;
  readonly operations: FleetOperations;
}) {
  const gt = useGT();
  const items = fleet.view === null ? [] : fleetAttention(fleet.view);
  if (items.length === 0) return null;
  return (
    <SettingsSection id="needs-attention" title={gt`Needs attention`}>
      {items.map((item) => (
        <AttentionRow key={item.key} item={item} fleet={fleet} operations={operations} />
      ))}
    </SettingsSection>
  );
}

function AttentionRow({
  item,
  fleet,
  operations,
}: {
  readonly item: FleetAttentionItem;
  readonly fleet: Fleet;
  readonly operations: FleetOperations;
}) {
  const gt = useGT();
  const messages = useMessages();
  const locale = useLocale();
  const navigate = useNavigate();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [details, setDetails] = useState(false);
  const startSignIn = useAtomCommand(serverEnvironment.startProviderAuth, {
    reportFailure: false,
    reportDefect: false,
  });
  const fleetSignIn = useAgentFleetSignIn({
    fleet,
    operations,
    agentKey: item.agentKey,
    // Only a sign-in needs to know how the agent signs in.
    instanceId: item.problem === "sign-in" ? item.instanceId : undefined,
  });
  const ready = fleetSignIn?.status === "ready" ? fleetSignIn : undefined;
  const copy = fleetAttentionCopy(
    item,
    { shares: ready?.plan.kind === "shared", locale, coordinator: fleet.coordinator },
    messages,
  );
  const first = item.hosts[0]!;
  // The agent's screen owns its sign-in, and shows the steps of one that is running.
  const openAgent = () =>
    void navigate({ to: "/settings/providers", search: { agent: item.agentKey } });
  const repair = () => {
    const fleetClient = fleet.fleetClient;
    if (
      fleetClient === null ||
      fleet.coordinator === null ||
      fleetClient.launchRepair === undefined
    ) {
      return;
    }
    const launch = fleetClient.launchRepair;
    setPending(true);
    setError(null);
    void runFleet(
      fleetClient.rpc
        .prepareRepair(fleet.coordinator, { descriptor: first.descriptor, scope: "fleet" })
        .pipe(Effect.flatMap(launch)),
    ).then((result) => {
      setPending(false);
      if (!result.ok) setError(result.message ?? gt`The change could not start. Try again.`);
    });
  };
  const act = () => {
    switch (copy.action) {
      case "sign-in":
        openAgent();
        return;
      case "share-sign-in":
        ready?.shareNow();
        return;
      case "sign-in-on-host":
        if (item.instanceId !== undefined) {
          void startSignIn({
            environmentId: first.environmentId,
            input: { instanceId: item.instanceId, interactionKinds: APP_INTERACTION_KINDS },
          });
        }
        openAgent();
        return;
      case "install":
      case "update":
        repair();
    }
  };
  const facts = [
    ...item.hosts.map((host) =>
      [host.name, host.version, host.descriptor.facts.manager].filter(Boolean).join("  "),
    ),
    ...(item.latest === undefined ? [] : [gt`Latest ${{ version: item.latest }}`]),
  ];
  const canAct =
    copy.action === "install" || copy.action === "update"
      ? fleet.fleetClient?.launchRepair !== undefined
      : true;
  return (
    <SettingsRow
      title={
        <span className="flex min-w-0 items-center gap-2">
          <ProviderInstanceIcon
            driverKind={item.driver}
            displayName={item.agent ?? item.driver}
            iconClassName="size-4 shrink-0"
          />
          <span className="min-w-0">{copy.title}</span>
        </span>
      }
      description={copy.detail}
      status={
        error ? (
          <p role="alert" className="text-destructive">
            {error}
          </p>
        ) : undefined
      }
      control={
        // Until the host says how this agent signs in, no sign-in is offered.
        item.problem === "sign-in" && fleetSignIn?.status === "checking" ? null : (
          <div className="flex items-center gap-1.5">
            <Button
              size="sm"
              variant="ghost-muted"
              aria-expanded={details}
              onClick={() => setDetails((open) => !open)}
            >
              <T>Details</T>
            </Button>
            {canAct ? (
              <Button size="sm" variant="outline" disabled={pending} onClick={act}>
                {copy.actionLabel}
              </Button>
            ) : null}
          </div>
        )
      }
    >
      {details ? (
        <pre className="select-text py-2 font-mono text-xs leading-relaxed whitespace-pre-wrap text-muted-foreground">
          {facts.join("\n")}
        </pre>
      ) : null}
    </SettingsRow>
  );
}
