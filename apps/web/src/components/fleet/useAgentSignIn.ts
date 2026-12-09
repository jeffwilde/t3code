import { useAtomValue } from "@effect/atom-react";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  compareHostNames,
  fleetSignInPlan,
  hostSignIn,
  signInCardState,
  type FleetSignInPlan,
  type SignInCardState,
} from "@t3tools/client-runtime/fleet";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type {
  EnvironmentId,
  FleetHostProvider,
  FleetOperation,
  ProviderAuthState,
  ProviderInstanceId,
  ServerProvider,
} from "@t3tools/contracts";
import { useGT } from "gt-react";
import { useEffect, useEffectEvent, useRef, useState } from "react";

import { m } from "../../i18n/messages";
import { useEnvironmentQuery } from "../../state/query";
import { environmentServerConfigsAtom, serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { APP_INTERACTION_KINDS } from "./appInteractionKinds";
import type { Fleet } from "./useFleet";
import type { FleetOperations } from "./useFleetOperations";

/** A record older than this reads "Not responding": hosts push every change they see. */
const NOT_RESPONDING_AFTER_MS = 10 * 60 * 1000;

export type HostSignInRowState =
  | "signed-in"
  | "not-signed-in"
  | "sharing"
  | "share-failed"
  | "off"
  | "not-installed"
  | "not-responding";

export interface AgentSignInHost {
  readonly environmentId: EnvironmentId;
  readonly name: string;
  readonly state: HostSignInRowState;
  readonly version: string | undefined;
  readonly observedAt: string | undefined;
  /** This app reaches the host, so its own settings can change from here. */
  readonly connected: boolean;
}

export type SignInStage =
  | { readonly kind: "rest" }
  | { readonly kind: "flow"; readonly state: ProviderAuthState; readonly host: EnvironmentId }
  | { readonly kind: "sharing"; readonly total: number }
  | { readonly kind: "abandoned" }
  | { readonly kind: "partial"; readonly missing: ReadonlyArray<string> };

/**
 * One agent's sign-in across the fleet, from the hosts' last known state: nothing waits on a
 * check. A share copies an existing sign-in to the hosts that miss it, from a host that has it; a
 * new sign-in starts only from Sign in or Sign in again, and shares itself when it finishes. The
 * phone runs the same flow.
 */
export function useAgentSignIn(input: {
  readonly fleet: Fleet;
  readonly operations: FleetOperations;
  readonly agentKey: string;
  readonly instanceId: ProviderInstanceId | undefined;
  /** The agent on hosts this app reaches; outside a fleet, these are its hosts. */
  readonly connected: ReadonlyArray<{
    readonly environmentId: EnvironmentId;
    readonly label: string;
    readonly provider: ServerProvider;
  }>;
  /** Limits' Sign in names this host. Absent: the coordinator, then the first host that runs the agent. */
  readonly environmentId?: EnvironmentId;
  /** Limits' Sign in names this method. Absent: the agent's shared sign-in method. */
  readonly methodId?: string;
}) {
  const gt = useGT();
  const { fleet, operations, agentKey, instanceId, connected } = input;
  const view = fleet.view;
  const coordinator = fleet.coordinator;
  const configs = useAtomValue(environmentServerConfigsAtom);
  const noFleet = coordinator === null || view === null;
  const fleetCells = view?.agents.find((agent) => agent.key === agentKey)?.hosts ?? [];
  const names = new Map<EnvironmentId, string>([
    ...connected.map((host) => [host.environmentId, host.label] as const),
    ...(view?.hosts.map(({ member }) => [member.environmentId, member.name] as const) ?? []),
  ]);
  const records = new Map(view?.hosts.map(({ member, record }) => [member.environmentId, record]));
  const live = (environmentId: EnvironmentId) =>
    connected.find((host) => host.environmentId === environmentId)?.provider;
  const hosts: ReadonlyArray<{
    readonly environmentId: EnvironmentId;
    readonly provider: FleetHostProvider | ServerProvider | undefined;
  }> = [
    ...fleetCells.map((cell) => ({
      environmentId: cell.environmentId,
      provider: live(cell.environmentId) ?? cell.provider,
    })),
    ...connected
      .filter((host) => !fleetCells.some((cell) => cell.environmentId === host.environmentId))
      .map((host) => ({ environmentId: host.environmentId, provider: host.provider })),
  ].sort((left, right) =>
    compareHostNames(
      names.get(left.environmentId) ?? left.environmentId,
      names.get(right.environmentId) ?? right.environmentId,
    ),
  );
  const runs = (provider: { installed: boolean; enabled: boolean } | undefined) =>
    provider !== undefined && provider.installed && provider.enabled;
  const running = hosts.filter((host) => runs(host.provider));
  const providers = hosts.map((host) => host.provider);
  const signedIn = running.filter((host) => host.provider!.auth.status === "authenticated");
  const missing = running.filter((host) => host.provider!.auth.status !== "authenticated");
  const reachable = (environmentId: EnvironmentId) => configs.has(environmentId);
  const canSignIn = (provider: (typeof hosts)[number]["provider"]) =>
    provider !== undefined &&
    (provider.driver === "acpRegistry" ||
      !("setup" in provider) ||
      provider.setup?.canAuthenticate === true);
  const sources = signedIn.filter((host) => reachable(host.environmentId));
  const source =
    sources.find((host) => host.environmentId === coordinator)?.environmentId ??
    sources[0]?.environmentId;
  const signInHosts = running.filter(
    (host) => reachable(host.environmentId) && canSignIn(host.provider),
  );
  const explicitHost =
    input.environmentId === undefined
      ? undefined
      : running.find((host) => host.environmentId === input.environmentId)?.environmentId;
  const signInHost =
    explicitHost ??
    signInHosts.find((host) => host.environmentId === coordinator)?.environmentId ??
    signInHosts[0]?.environmentId;
  const sourceAuth = useEnvironmentQuery(
    source !== undefined && instanceId !== undefined
      ? serverEnvironment.providerAuthState({ environmentId: source, input: { instanceId } })
      : null,
  );
  const signInAuth = useEnvironmentQuery(
    signInHost !== undefined && instanceId !== undefined
      ? serverEnvironment.providerAuthState({ environmentId: signInHost, input: { instanceId } })
      : null,
  );
  const startAuth = useAtomCommand(serverEnvironment.startProviderAuth, {
    reportFailure: false,
    reportDefect: false,
  });
  const cancelAuth = useAtomCommand(serverEnvironment.cancelProviderAuth, {
    reportFailure: false,
    reportDefect: false,
  });
  const [share, setShare] = useState<{
    readonly operationId: string;
    readonly via: EnvironmentId;
    readonly targets: ReadonlyArray<EnvironmentId>;
    readonly afterSignIn: boolean;
  } | null>(null);
  const [shareFailure, setShareFailure] = useState<string | null>(null);
  const [flowId, setFlowId] = useState<string | null>(null);
  const [openedAt] = useState(() => Date.now());
  const sharedFlow = useRef<string | null>(null);
  const operation = useEnvironmentQuery(
    share !== null
      ? serverEnvironment.fleetOperationState({
          environmentId: share.via,
          input: { operationId: share.operationId },
        })
      : null,
  ).data as FleetOperation | null | undefined;

  const planFrom = (
    from: EnvironmentId,
    methods: ProviderAuthState["methods"] | undefined,
  ): FleetSignInPlan | undefined =>
    instanceId === undefined
      ? undefined
      : fleetSignInPlan({ coordinator: from, instanceId, methods, hosts: fleetCells });

  async function shareTo(
    targets: ReadonlyArray<EnvironmentId>,
    from: EnvironmentId | undefined = source,
    afterSignIn = false,
  ): Promise<void> {
    setShareFailure(null);
    if (targets.length === 0) return;
    if (from === undefined) {
      setShareFailure(gt`No host this app reaches is signed in to share from.`);
      return;
    }
    const methods = (from === source ? sourceAuth.data : signInAuth.data)?.methods;
    const plan = planFrom(from, methods);
    if (plan === undefined || plan.kind !== "shared") {
      setShareFailure(gt`This agent's sign-in can't be shared. Sign in on each host.`);
      return;
    }
    const started = await operations.begin(plan.request, targets, from);
    if ("reason" in started) setShareFailure(started.reason);
    else setShare({ operationId: started.id, via: from, targets, afterSignIn });
  }

  async function signIn(): Promise<void> {
    setShareFailure(null);
    if (signInHost === undefined || instanceId === undefined) return;
    const plan = planFrom(signInHost, signInAuth.data?.methods);
    const methodId = input.methodId ?? (plan?.kind === "shared" ? plan.method.id : undefined);
    const started = await startAuth({
      environmentId: signInHost,
      input: {
        instanceId,
        ...(methodId !== undefined ? { methodId } : {}),
        interactionKinds: APP_INTERACTION_KINDS,
      },
    });
    if (started._tag === "Success") {
      sharedFlow.current = null;
      setFlowId(started.value.flowId ?? null);
      return;
    }
    if (isAtomCommandInterrupted(started)) return;
    const failure = squashAtomCommandFailure(started);
    setShareFailure(
      thrownErrorMessage(failure, m) ?? gt`Sign-in didn't finish. Nothing was shared.`,
    );
  }

  const flowState =
    flowId !== null && signInAuth.data?.flowId === flowId ? signInAuth.data : undefined;
  const others = running
    .map((host) => host.environmentId)
    .filter((environmentId) => environmentId !== signInHost);
  const shareAfterSignIn = useEffectEvent((finished: string) => {
    if (sharedFlow.current === finished) return;
    sharedFlow.current = finished;
    if (others.length > 0) void shareTo(others, signInHost, true);
  });
  const flowPhase = flowState?.phase;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a finished sign-in starts its own share once, when its flow succeeds
  useEffect(() => {
    // oxlint-disable-next-line react/set-state-in-effect -- the share starts on the host, which answers later; its start clears an older failure first.
    if (flowPhase === "succeeded" && flowId !== null) shareAfterSignIn(flowId);
  }, [flowPhase, flowId]);

  // A host the share names reads "Sharing…" until the share says otherwise.
  const hostPhase = (environmentId: EnvironmentId) =>
    share !== null && share.targets.includes(environmentId)
      ? (operation?.hosts[environmentId]?.phase ?? "pending")
      : undefined;
  const shareRunning =
    share !== null &&
    (operation === undefined ||
      operation === null ||
      share.targets.some((target) => {
        const phase = operation.hosts[target]?.phase;
        return phase === undefined || phase === "pending" || phase === "running";
      }));
  const shareFailedOn =
    share === null || shareRunning
      ? []
      : share.targets.filter((target) => operation?.hosts[target]?.phase !== "succeeded");

  const rows: ReadonlyArray<AgentSignInHost> = hosts.map((host) => {
    const record = records.get(host.environmentId);
    const observedAt = record?.observedAt;
    const stale =
      (!noFleet && record === undefined) ||
      (observedAt !== undefined && openedAt - Date.parse(observedAt) > NOT_RESPONDING_AFTER_MS);
    const provider = host.provider;
    const version =
      provider === undefined
        ? undefined
        : (("installedVersion" in provider ? provider.installedVersion : undefined) ??
          provider.version ??
          undefined);
    const phase = hostPhase(host.environmentId);
    const isConnected = reachable(host.environmentId);
    const state: HostSignInRowState =
      phase === "pending" || phase === "running"
        ? "sharing"
        : phase !== undefined && phase !== "succeeded" && !shareRunning
          ? "share-failed"
          : provider === undefined || !provider.installed
            ? "not-installed"
            : !provider.enabled
              ? "off"
              : provider.auth.status === "authenticated" || phase === "succeeded"
                ? "signed-in"
                : !isConnected && stale
                  ? "not-responding"
                  : hostSignIn(provider, providers) === "signed-in"
                    ? "signed-in"
                    : "not-signed-in";
    return {
      environmentId: host.environmentId,
      name: names.get(host.environmentId) ?? host.environmentId,
      state,
      version,
      observedAt,
      connected: isConnected,
    };
  });

  const missingNames = missing
    .filter((host) => hostPhase(host.environmentId) !== "succeeded")
    .map((host) => names.get(host.environmentId) ?? host.environmentId);
  const card: SignInCardState = signInCardState({ total: running.length, missing: missingNames });

  const stage: SignInStage =
    flowState !== undefined &&
    (flowState.phase === "starting" ||
      flowState.phase === "waiting" ||
      flowState.phase === "verifying")
      ? { kind: "flow", state: flowState, host: signInHost! }
      : flowState !== undefined && (flowState.phase === "failed" || flowState.phase === "cancelled")
        ? { kind: "abandoned" }
        : share?.afterSignIn === true && shareRunning
          ? { kind: "sharing", total: share.targets.length + 1 }
          : shareFailedOn.length > 0
            ? {
                kind: "partial",
                missing: shareFailedOn.map((target) => names.get(target) ?? target),
              }
            : { kind: "rest" };
  const signInMethods = signInAuth.data?.methods;

  return {
    signsIn: signInHost !== undefined,
    hosts: rows,
    card,
    perHost:
      noFleet ||
      (signInHost !== undefined &&
        signInMethods !== undefined &&
        planFrom(signInHost, signInMethods)?.kind === "per-host"),
    stage,
    source,
    signInHost,
    shareRunning,
    shareFailure,
    /** Shares the existing sign-in to the hosts that miss it. Never starts a new sign-in. */
    shareToMissing: () => shareTo(missing.map((host) => host.environmentId)),
    shareToHosts: (targets: ReadonlyArray<EnvironmentId>) => shareTo(targets),
    signIn,
    cancel: () => {
      if (signInHost !== undefined && instanceId !== undefined && flowId !== null)
        void cancelAuth({ environmentId: signInHost, input: { instanceId, flowId } });
      setFlowId(null);
    },
    dismiss: () => {
      setFlowId(null);
      setShare(null);
      setShareFailure(null);
    },
  };
}

export type AgentSignIn = ReturnType<typeof useAgentSignIn>;
