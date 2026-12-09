import { useAtomValue } from "@effect/atom-react";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  FLEET_UPDATE_DONE_MS,
  FLEET_UPDATE_NO_CHECKOUT,
  fleetNeedsAttention,
  fleetUpdateBrief,
  fleetUpdatePhase,
  fleetUpdateText,
  pickFleetUpdateHost,
  formatConjunctionList,
  needsAttentionCount,
  shareButtonLabel,
  signInCardState,
  signInRowText,
  type FleetSignInRow,
  type FleetUpdateRow as FleetUpdateModel,
  type FleetUpdateRun,
  type FleetViewModel,
} from "@t3tools/client-runtime/fleet";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  CommandId,
  DEFAULT_RUNTIME_MODE,
  ProviderDriverKind,
  type EnvironmentId,
  type ProjectId,
} from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { part, plural, useGT, useLocale, useMessages } from "gt-react";
import { useEffect, useState } from "react";

import { m } from "../../i18n/messages";
import { randomUUID } from "../../lib/utils";
import { environmentServerConfigsAtom, serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { ProviderInstanceIcon } from "../chat/ProviderInstanceIcon";
import { SettingsRow, SettingsSection } from "../settings/settingsLayout";
import { Button } from "../ui/button";
import { rememberFleetUpdate, useFleetUpdateRun } from "./fleetUpdateStore";
import { useAgentSignIn } from "./useAgentSignIn";
import { useFleet, type Fleet } from "./useFleet";
import type { FleetOperations } from "./useFleetOperations";

/** The wall clock, read when an update starts. */
const clockNow = () => Date.now();

/** The rows Needs attention shows, on the Agents entry in Settings; nothing when none. */
export function FleetAttentionBadge() {
  const gt = useGT();
  const fleet = useFleet();
  const count = fleet.view === null ? 0 : needsAttentionCount(fleetNeedsAttention(fleet.view));
  if (count === 0) return null;
  return (
    <span
      className="ms-auto rounded-full bg-destructive px-1.5 text-3xs leading-4 font-medium text-white tabular-nums"
      aria-label={gt`${plural({ count }, { one: part`${{ count }} item needs attention`, other: part`${{ count }} items need attention` })}`}
    >
      {count}
    </span>
  );
}

/**
 * Agents > Needs attention: the fleet update row first, then one sign-in row per agent, in the
 * fixed agent order. At most seven rows; absent when all is well. The phone shows the same.
 */
export function FleetAttentionSection({
  fleet,
  operations,
}: {
  readonly fleet: Fleet;
  readonly operations: FleetOperations;
}) {
  const gt = useGT();
  const run = useFleetUpdateRun();
  const view = fleet.view;
  if (view === null) return null;
  const section = fleetNeedsAttention(view);
  if (section.update === undefined && run === null && section.signIns.length === 0) return null;
  return (
    <SettingsSection id="needs-attention" title={gt`Needs attention`}>
      <FleetUpdateRow view={view} row={section.update} coordinator={fleet.coordinator} />
      {section.signIns.map((row) => (
        <SignInRow key={row.key} row={row} fleet={fleet} operations={operations} />
      ))}
    </SettingsSection>
  );
}

/**
 * One agent that misses a sign-in somewhere. "Share to mack" copies the existing sign-in to the
 * missing hosts right here; "Sign in" opens the agent's page with the sign-in started. A failure
 * is said on the agent's page only: here the row simply stays.
 */
function SignInRow({
  row,
  fleet,
  operations,
}: {
  readonly row: FleetSignInRow;
  readonly fleet: Fleet;
  readonly operations: FleetOperations;
}) {
  const gt = useGT();
  const messages = useMessages();
  const locale = useLocale();
  const navigate = useNavigate();
  const signIn = useAgentSignIn({
    fleet,
    operations,
    agentKey: row.agentKey,
    instanceId: row.item.instanceId,
    connected: [],
  });
  const missing = row.missing.map((host) => host.name);
  const state = signInCardState({ total: row.total, missing });
  const shares = state.kind === "some";
  return (
    <SettingsRow
      title={
        <span className="flex min-w-0 items-center gap-2">
          <ProviderInstanceIcon
            driverKind={row.item.driver}
            displayName={row.agent}
            iconClassName="size-4 shrink-0"
          />
          <span className="min-w-0">{row.agent}</span>
        </span>
      }
      description={
        <span className={state.kind === "none" ? "block truncate" : undefined}>
          {signInRowText(state, { locale }, messages)}
        </span>
      }
      control={
        signIn.shareRunning ? (
          <span className="text-sm text-muted-foreground">
            {missing.length === 1
              ? gt`Sharing to ${{ host: missing[0]! }}…`
              : gt`Sharing to ${{ count: missing.length }} hosts…`}
          </span>
        ) : (
          <Button
            size="sm"
            variant="outline"
            onClick={() => {
              if (shares) void signIn.shareToMissing();
              else
                void navigate({
                  to: "/settings/providers",
                  search: { agent: row.agentKey, signIn: true },
                });
            }}
          >
            {shares ? shareButtonLabel(missing, messages) : gt({ context: "button" })`Sign in`}
          </Button>
        )
      }
    />
  );
}

/** The one fleet update row: first in Needs attention while anything is newer or differs. */
export function FleetUpdateRow({
  view,
  row,
  coordinator,
}: {
  readonly view: FleetViewModel;
  readonly row: FleetUpdateModel | undefined;
  readonly coordinator: EnvironmentId | null;
}) {
  const gt = useGT();
  const messages = useMessages();
  const locale = useLocale();
  const run = useFleetUpdateRun();
  const [now, setNow] = useState(() => Date.now());
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const prepare = useAtomCommand(serverEnvironment.prepareFleetRepair, {
    reportFailure: false,
    reportDefect: false,
  });
  const launch = useAtomCommand(serverEnvironment.launchThread, {
    reportFailure: false,
    reportDefect: false,
  });
  const serverConfigs = useAtomValue(environmentServerConfigsAtom);
  const phase = fleetUpdatePhase(view, run, now);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a running update is judged against the clock
  useEffect(() => {
    if (run === null) return;
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, [run]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the done line stays five seconds, then the row goes
  useEffect(() => {
    if (phase.kind !== "done") return;
    const timer = setTimeout(() => rememberFleetUpdate(null), FLEET_UPDATE_DONE_MS);
    return () => clearTimeout(timer);
  }, [phase.kind]);

  if (phase.kind === "rest" && row === undefined) return null;

  const failureText = (failure: unknown) => thrownErrorMessage(failure, m) ?? gt`Could not start.`;

  async function launchUpdate(
    only: { id: EnvironmentId; name: string } | undefined,
    targets: FleetUpdateRun["targets"],
    hosts: FleetUpdateRun["hosts"],
    ref: { readonly environmentId: EnvironmentId; readonly projectId: ProjectId },
  ) {
    const sessionName =
      view.hosts.find(({ member }) => member.environmentId === ref.environmentId)?.member.name ??
      "";
    const settings = serverConfigs.get(ref.environmentId)?.settings;
    const modelSelection = settings?.defaultModelSelection;
    if (modelSelection === undefined || modelSelection === null) {
      setError(gt`Pick a default model on ${{ host: sessionName }} first.`);
      return;
    }
    const names = new Map(view.hosts.map(({ member }) => [member.environmentId, member.name]));
    const launched = await launch({
      environmentId: ref.environmentId,
      input: {
        commandId: CommandId.make(randomUUID()),
        creationSource: "web",
        projectId: ref.projectId,
        title: gt`Update agents`,
        modelSelection,
        runtimeMode: settings?.defaultRuntimeMode ?? DEFAULT_RUNTIME_MODE,
        interactionMode: "default",
        workspaceStrategy: { type: "root" },
        initialMessage: {
          text: fleetUpdateBrief({
            targets,
            hosts: hosts.map((host) => names.get(host) ?? host),
            ...(only === undefined ? {} : { only: only.name }),
          }),
          attachments: [],
        },
      },
    });
    if (launched._tag === "Failure") {
      if (!isAtomCommandInterrupted(launched))
        setError(failureText(squashAtomCommandFailure(launched)));
      return;
    }
    const startedAt = clockNow();
    setNow(startedAt);
    rememberFleetUpdate({
      startedAt,
      targets,
      hosts,
      ...(only === undefined ? {} : { only: only.id }),
      sessionHost: ref.environmentId,
    });
  }

  async function start(only?: { id: EnvironmentId; name: string }) {
    const targets = run?.targets ?? row?.targets ?? [];
    const hosts = run?.hosts ?? row?.hosts.map((host) => host.environmentId) ?? [];
    const candidates = view.hosts.flatMap(({ member }) => {
      const config = serverConfigs.get(member.environmentId);
      if (config === undefined) return [];
      return [{ environmentId: member.environmentId, os: config.environment.platform.os }];
    });
    if (coordinator === null && candidates.length === 0) {
      setError(gt`No host is connected.`);
      return;
    }
    setStarting(true);
    setError(null);
    let lastError: string | null = null;
    let project: { readonly environmentId: EnvironmentId; readonly projectId: ProjectId } | null =
      null;
    const picked = await pickFleetUpdateHost(coordinator, candidates, async (environmentId) => {
      const prepared = await prepare({
        environmentId,
        input: {
          descriptor: {
            kind: "provider.version",
            subject: { driver: ProviderDriverKind.make("codex") },
            facts: {},
            actions: ["fix-with-agent"],
          },
          scope: "fleet",
        },
      });
      if (prepared._tag === "Failure") {
        if (isAtomCommandInterrupted(prepared)) return "interrupted";
        lastError = failureText(squashAtomCommandFailure(prepared));
        return "failed";
      }
      const ref = prepared.value.projectRef;
      if (ref.kind !== "config-repository") return "scratch";
      project = ref;
      return "config-repository";
    });
    if (picked.kind === "host" && project !== null) {
      await launchUpdate(only, targets, hosts, project);
    } else if (picked.kind === "unreachable") {
      setError(lastError ?? gt`Could not start.`);
    } else if (picked.kind === "none") {
      setError(FLEET_UPDATE_NO_CHECKOUT);
    }
    setStarting(false);
  }

  const resting = row === undefined ? undefined : fleetUpdateText(row, messages);
  const title =
    phase.kind === "done"
      ? gt`✓ All agents up to date on every host`
      : phase.kind === "failed"
        ? gt`Update failed on ${{
            hosts: formatConjunctionList(
              phase.hosts.map((host) => host.name),
              locale,
              messages,
            ),
          }}. Other hosts are up to date.`
        : (resting?.title ?? gt`Agent updates available`);
  const subtitle =
    phase.kind === "running"
      ? gt`Rolling out to ${{ host: phase.next }}`
      : phase.kind === "rest"
        ? resting?.subtitle
        : undefined;
  return (
    <SettingsRow
      title={title}
      description={
        // The version list wraps only between entries ("Codex 0.172.0 → 0.174.0").
        subtitle?.split(" · ").map((entry, index) => (
          <span key={entry}>
            {index > 0 ? " · " : null}
            <span className="whitespace-nowrap">{entry}</span>
          </span>
        ))
      }
      status={
        error !== null ? (
          <p role="alert" className="text-destructive">
            {error}
          </p>
        ) : undefined
      }
      control={
        phase.kind === "running" ? (
          <span className="text-sm text-muted-foreground tabular-nums">
            {gt`Updating… ${{ done: phase.done }} of ${{ total: phase.total }} hosts`}
          </span>
        ) : phase.kind === "failed" ? (
          <Button
            size="sm"
            variant="outline"
            disabled={starting}
            onClick={() => void start(phase.hosts[0])}
          >
            {gt`Retry on ${{ host: phase.hosts[0]!.name }}`}
          </Button>
        ) : phase.kind === "rest" ? (
          <Button size="sm" variant="outline" disabled={starting} onClick={() => void start()}>
            {gt`Update all agents on every host`}
          </Button>
        ) : null
      }
    />
  );
}
