import { useAtomRefresh } from "@effect/atom-react";
import {
  FleetError,
  type EnvironmentId,
  type FleetMember,
  type FleetOperation,
  type FleetOperationRequest,
  type ProviderDriverKind,
  type RepairDescriptor,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import { T, useGT } from "gt-react";
import { useState } from "react";

import { fleetSignInPlan } from "@t3tools/client-runtime/fleet";

import { Button } from "../ui/button";
import { useFleetClient, type FleetClient } from "./fleetClient";
import { fleetViewAtom, startFleetOperation } from "./fleetModels";
import { FleetOperationPanel } from "./FleetOperationPanel";
import { runFleet, useFleetAtom } from "./fleetRun";
import { agentRows, type AgentCellStatus } from "./fleetView.logic";

export interface ConnectedHost {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly origin: string;
}

/** Every host and every agent on them, with the fleet-wide actions. */
export function FleetView(props: {
  readonly coordinator: EnvironmentId;
  readonly defaultHost: EnvironmentId | null;
  readonly onMakeDefault?: (environmentId: EnvironmentId) => void;
  /** Hosts this client holds a session to; the ones outside the fleet can join it. */
  readonly connectedHosts?: ReadonlyArray<ConnectedHost>;
  /** Opens the app's own pairing, which redeems an offer on this device. */
  readonly onPairNewHost?: () => void;
  readonly agentLabel?: (driver: ProviderDriverKind) => string;
}) {
  const client = useFleetClient();
  if (client === null) return null;
  return <FleetViewWithClient client={client} {...props} />;
}

function FleetViewWithClient({
  client,
  coordinator,
  defaultHost,
  onMakeDefault,
  connectedHosts = [],
  onPairNewHost,
  agentLabel = driverId,
}: Parameters<typeof FleetView>[0] & { readonly client: FleetClient }) {
  const gt = useGT();
  const viewAtom = fleetViewAtom(client, coordinator);
  const { value, error: loadError } = useFleetAtom(viewAtom);
  const refresh = useAtomRefresh(viewAtom);
  const [operations, setOperations] = useState<ReadonlyArray<string>>([]);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (value === null) {
    return loadError ? (
      <p role="alert" className="text-sm text-destructive">
        {loadError}
      </p>
    ) : (
      <p className="text-sm text-muted-foreground">
        <T>Connecting to the fleet…</T>
      </p>
    );
  }
  const { members, view } = value;
  const nameOf = (environmentId: EnvironmentId) =>
    members.find((member) => member.environmentId === environmentId)?.name ?? environmentId;

  const act = async (effect: Effect.Effect<FleetOperation, FleetError>) => {
    if (pending) return;
    setPending(true);
    setError(null);
    const result = await runFleet(effect);
    setPending(false);
    if (result.ok) setOperations((current) => [result.value.id, ...current]);
    else setError(result.message ?? gt`The fleet did not start that change. Try again.`);
  };
  const start = (request: FleetOperationRequest, hosts?: ReadonlyArray<EnvironmentId>) =>
    void act(startFleetOperation(client, coordinator, request, hosts));

  // The phone's plan: shared from the coordinator to every host that runs the agent, else per host.
  const signIn = (row: ReturnType<typeof agentRows>[number]) =>
    void act(
      Stream.runHead(client.rpc.providerAuth.state(coordinator, row.instanceId!)).pipe(
        Effect.map((state) =>
          fleetSignInPlan({
            coordinator,
            instanceId: row.instanceId!,
            methods: Option.getOrUndefined(state)?.methods,
            hosts: view.agents.find((agent) => agent.driver === row.driver)?.hosts ?? [],
          }),
        ),
        Effect.flatMap((plan) =>
          plan.kind === "per-host"
            ? Effect.fail(
                new FleetError({
                  reason: "invalid",
                  detail: gt`This agent keeps its sign-in on each host. Sign in on each host in its provider settings.`,
                }),
              )
            : startFleetOperation(client, coordinator, plan.request, plan.targets),
        ),
      ),
    );

  const fix = (descriptor: RepairDescriptor) => {
    const launch = client.launchRepair;
    if (launch === undefined) return;
    void (async () => {
      setPending(true);
      setError(null);
      const result = await runFleet(
        client.rpc
          .prepareRepair(coordinator, { descriptor, scope: "fleet" })
          .pipe(Effect.flatMap(launch)),
      );
      setPending(false);
      if (!result.ok) setError(result.message ?? gt`The fix could not start. Try again.`);
    })();
  };

  const outside = connectedHosts.filter(
    (host) => !members.some((member) => member.environmentId === host.environmentId),
  );
  const rows = agentRows(view);

  return (
    <section className="grid gap-6" aria-label={gt`Fleet`}>
      <div className="grid gap-2">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-sm font-medium text-foreground">
            <T>Hosts</T>
          </h2>
          <Button size="sm" variant="ghost-muted" disabled={pending} onClick={refresh}>
            <T>Refresh</T>
          </Button>
        </div>
        <ul className="grid gap-2">
          {view.hosts.map(({ member, record }) => (
            <li
              key={member.environmentId}
              className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border/70 px-3 py-2 text-sm"
            >
              <span className="min-w-0">
                <span className="text-foreground">{member.name}</span>
                <span className="ml-2 text-xs text-muted-foreground">
                  {record === undefined
                    ? gt`Not reporting`
                    : gt`Version ${{ version: record.serverVersion }}`}
                  {record?.installation.route ? ` · ${record.installation.route.label}` : null}
                </span>
              </span>
              <span className="flex flex-wrap gap-1.5">
                {member.environmentId === defaultHost ? (
                  <span className="text-xs text-muted-foreground">
                    <T>Default</T>
                  </span>
                ) : onMakeDefault ? (
                  <Button
                    size="sm"
                    variant="ghost-muted"
                    onClick={() => onMakeDefault(member.environmentId)}
                  >
                    <T>Make default</T>
                  </Button>
                ) : null}
                <Button
                  size="sm"
                  variant="ghost-muted"
                  disabled={pending}
                  onClick={() =>
                    start({ kind: "host.remove", environmentId: member.environmentId })
                  }
                >
                  <T>Remove host</T>
                </Button>
              </span>
            </li>
          ))}
          {outside.map((host) => (
            <li
              key={host.environmentId}
              className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-dashed border-border/70 px-3 py-2 text-sm"
            >
              <span className="text-foreground">{host.label}</span>
              <Button
                size="sm"
                variant="outline"
                disabled={pending}
                onClick={() =>
                  start({
                    kind: "host.add",
                    member: toMember(host),
                  })
                }
              >
                <T>Add to fleet</T>
              </Button>
            </li>
          ))}
        </ul>
        <div className="flex flex-wrap gap-1.5">
          {onPairNewHost ? (
            <Button size="sm" variant="outline" disabled={pending} onClick={onPairNewHost}>
              <T>Add a host</T>
            </Button>
          ) : null}
          <Button
            size="sm"
            variant="ghost-muted"
            disabled={pending}
            onClick={() => start({ kind: "host.add" })}
          >
            <T>Set up a new host with an agent</T>
          </Button>
        </div>
      </div>

      <div className="grid gap-2">
        <h2 className="text-sm font-medium text-foreground">
          <T>Agents</T>
        </h2>
        {rows.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            <T>No host reports an agent yet.</T>
          </p>
        ) : (
          <ul className="grid gap-2">
            {rows.map((row) => (
              <li
                key={row.driver}
                className="grid gap-2 rounded-lg border border-border/70 px-3 py-2 text-sm"
                aria-label={agentLabel(row.driver)}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-foreground">{agentLabel(row.driver)}</span>
                  <span className="flex flex-wrap gap-1.5">
                    {row.canEnable ? (
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={pending}
                        onClick={() => start({ kind: "agent.enable", driver: row.driver })}
                      >
                        <T>Enable on fleet</T>
                      </Button>
                    ) : null}
                    {row.needsSignIn && row.instanceId !== undefined ? (
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={pending}
                        onClick={() => signIn(row)}
                      >
                        <T>Sign in</T>
                      </Button>
                    ) : null}
                    {row.repairs[0] !== undefined && client.launchRepair !== undefined ? (
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={pending}
                        onClick={() => fix(row.repairs[0]!)}
                      >
                        <T>Fix</T>
                      </Button>
                    ) : null}
                  </span>
                </div>
                <ul className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
                  {row.cells.map((cell) => (
                    <li key={cell.environmentId} data-agent-status={cell.status}>
                      {nameOf(cell.environmentId)}: <CellStatus status={cell.status} />
                      {cell.version ? ` ${cell.version}` : null}
                    </li>
                  ))}
                </ul>
              </li>
            ))}
          </ul>
        )}
      </div>

      {operations.map((operationId) => (
        <FleetOperationPanel
          key={operationId}
          coordinator={coordinator}
          operationId={operationId}
          members={members}
        />
      ))}
      {error ? (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      ) : null}
    </section>
  );
}

const driverId = (driver: ProviderDriverKind): string => driver;

function toMember(host: ConnectedHost): FleetMember {
  return { environmentId: host.environmentId, name: host.label, origin: host.origin };
}

function CellStatus({ status }: { readonly status: AgentCellStatus }) {
  const gt = useGT();
  switch (status) {
    case "ready":
      return gt`Ready`;
    case "signed-out":
      return gt`Needs sign-in`;
    case "checking":
      return gt`Checking`;
    case "off":
      return gt`Off`;
    case "missing":
      return gt`Not on this host`;
  }
}
