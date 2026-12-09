import { useAtomValue } from "@effect/atom-react";
import {
  fleetUpdateText,
  type FleetUpdateRow as FleetUpdateModel,
  type FleetViewModel,
} from "@t3tools/client-runtime/fleet";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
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
import { formatConjunctionList } from "@t3tools/client-runtime/fleet";
import { useGT, useLocale, useMessages } from "gt-react-native";
import { useEffect, useState } from "react";
import { View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { m } from "../../i18n/messages";
import { uuidv4 } from "../../lib/uuid";
import { environmentServerConfigsAtom, serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { keepEntriesWhole } from "./keepEntriesWhole";
import {
  FLEET_UPDATE_DONE_MS,
  FLEET_UPDATE_NO_CHECKOUT,
  fleetUpdateBrief,
  fleetUpdatePhase,
  pickFleetUpdateHost,
  rememberFleetUpdate,
  useFleetUpdateRun,
  type FleetUpdateRun,
} from "./fleetUpdate";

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
  const prepare = useAtomCommand(serverEnvironment.prepareFleetRepair, { reportFailure: false });
  const launch = useAtomCommand(serverEnvironment.launchThread, { reportFailure: false });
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
    const timer = setTimeout(() => void rememberFleetUpdate(null), FLEET_UPDATE_DONE_MS);
    return () => clearTimeout(timer);
  }, [phase.kind]);

  if (phase.kind === "rest" && row === undefined) return null;

  const failureText = (failure: unknown) =>
    failure instanceof Error ? (errorDisplayMessage(failure, m) ?? failure.message) : undefined;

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
        lastError = failureText(squashAtomCommandFailure(prepared)) ?? gt`Could not start.`;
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

  async function launchUpdate(
    only: { id: EnvironmentId; name: string } | undefined,
    targets: FleetUpdateRun["targets"],
    hosts: FleetUpdateRun["hosts"],
    ref: { readonly environmentId: EnvironmentId; readonly projectId: ProjectId },
  ) {
    const sessionName = view.hosts.find(({ member }) => member.environmentId === ref.environmentId)
      ?.member.name;
    const settings = serverConfigs.get(ref.environmentId)?.settings;
    const modelSelection = settings?.defaultModelSelection;
    if (modelSelection === undefined || modelSelection === null) {
      setError(gt`Pick a default model on ${{ host: sessionName ?? "" }} first.`);
      return;
    }
    const names = new Map(view.hosts.map(({ member }) => [member.environmentId, member.name]));
    const launched = await launch({
      environmentId: ref.environmentId,
      input: {
        commandId: CommandId.make(uuidv4()),
        creationSource: "mobile",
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
        setError(failureText(squashAtomCommandFailure(launched)) ?? gt`Could not start.`);
      return;
    }
    const startedAt = Date.now();
    setNow(startedAt);
    await rememberFleetUpdate({
      startedAt,
      targets,
      hosts,
      ...(only === undefined ? {} : { only: only.id }),
      sessionHost: ref.environmentId,
    });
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
  const accessory =
    phase.kind === "running" ? (
      <Text className="text-sm text-foreground-muted" numberOfLines={1}>
        {gt`Updating… ${{ done: phase.done }} of ${{ total: phase.total }} hosts`}
      </Text>
    ) : phase.kind === "failed" ? (
      <Button
        fullWidth
        tone="secondary"
        label={gt`Retry on ${{ host: phase.hosts[0]!.name }}`}
        disabled={starting}
        loading={starting}
        onPress={() => void start(phase.hosts[0])}
      />
    ) : phase.kind === "rest" ? (
      <Button
        fullWidth
        tone="secondary"
        label={gt`Update all agents on every host`}
        disabled={starting}
        loading={starting}
        onPress={() => void start()}
      />
    ) : null;
  // Text first, the button under it at full width: a narrow phone keeps the title on its
  // lines. The version list breaks only between entries ("Codex 0.174.0 · OpenCode 2.4.5").
  return (
    <View className="gap-2 px-4 py-3">
      <Text className="text-base text-foreground">{title}</Text>
      {subtitle !== undefined ? (
        <Text className="text-sm text-foreground-muted">{keepEntriesWhole(subtitle)}</Text>
      ) : null}
      {accessory !== null ? <View className="items-stretch pt-1">{accessory}</View> : null}
      {error !== null ? <Text className="text-sm text-danger-foreground">{error}</Text> : null}
    </View>
  );
}
