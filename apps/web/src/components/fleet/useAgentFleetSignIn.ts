import { useAtomValue } from "@effect/atom-react";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  fleetSignInPlan,
  shareWhenSignedIn,
  type FleetSignInPlan,
} from "@t3tools/client-runtime/fleet";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type {
  EnvironmentId,
  ProviderAuthInteractionKind,
  ProviderInstanceId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { useGT } from "gt-react";
import { useState } from "react";

import { m } from "../../i18n/messages";
import { useEnvironmentQuery } from "../../state/query";
import { environmentServerConfigsAtom, serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { runFleet } from "./fleetRun";
import type { Fleet } from "./useFleet";
import type { FleetOperations } from "./useFleetOperations";

/**
 * Steps this app shows during a sign-in. A host sends `code` to a client that lists it, so a code
 * the provider page shows is typed back here, and `terminal` only for a method with no code step.
 */
export const APP_INTERACTION_KINDS: ReadonlyArray<ProviderAuthInteractionKind> = [
  "browser",
  "deviceCode",
  "credentials",
  "code",
  "terminal",
];

/** Why a sign-in or its share did not happen; the agent screen shows it as an alert. */
export interface SignInFailure {
  readonly title: string;
  readonly detail: string;
}

export type AgentFleetSignIn =
  /** The fleet, or the sign-in host's methods, are still loading. */
  | { readonly status: "checking" }
  | { readonly status: "error"; readonly retry: () => void }
  | {
      readonly status: "ready";
      readonly plan: FleetSignInPlan;
      /** The host that runs the sign-in and starts the share. */
      readonly signInHost: EnvironmentId;
      /** Hosts the plan reaches, and how many of them are signed in already. */
      readonly hosts: number;
      readonly signedIn: number;
      /** A sign-in is shared from its host, so sharing needs it signed in there. */
      readonly signInHostSignedIn: boolean;
      /** A sign-in is running on that host; its steps show under the button. */
      readonly signingIn: boolean;
      /** A sign-in this app started is waiting to be shared once it finishes. */
      readonly sharePending: boolean;
      readonly failure: SignInFailure | null;
      readonly dismissFailure: () => void;
      readonly cancel: () => void;
      /** Signs in on the sign-in host, then shares that sign-in with every host in the plan. */
      readonly signIn: () => Promise<void>;
      /** Shares the sign-in host's sign-in now, with the hosts that miss it. */
      readonly shareNow: () => void;
    };

/**
 * How one agent signs in across the fleet from this app; null when no host can. The sign-in runs
 * on the coordinator if it runs the agent, else the first host that does, and that host starts the
 * share, since it holds the credential. The phone does the same.
 */
export function useAgentFleetSignIn(input: {
  readonly fleet: Fleet;
  readonly operations: FleetOperations;
  readonly agentKey: string;
  readonly instanceId: ProviderInstanceId | undefined;
}): AgentFleetSignIn | null {
  const gt = useGT();
  const { coordinator, view, fleetClient } = input.fleet;
  const { instanceId, operations } = input;
  const serverConfigs = useAtomValue(environmentServerConfigsAtom);
  const providerOn = (environmentId: EnvironmentId) =>
    serverConfigs
      .get(environmentId)
      ?.providers.find((provider) => provider.instanceId === instanceId);
  // Only a host whose agent runs a sign-in has sign-in state to ask for; any other refuses.
  const signsInOn = (environmentId: EnvironmentId) => {
    const provider = providerOn(environmentId);
    return (
      provider !== undefined &&
      provider.installed &&
      provider.enabled &&
      provider.setup?.canAuthenticate === true
    );
  };
  const candidates =
    coordinator === null
      ? []
      : [
          coordinator,
          ...(view?.hosts ?? [])
            .map(({ member }) => member.environmentId)
            .filter((environmentId) => environmentId !== coordinator),
        ];
  const signInHost = candidates.find(signsInOn);
  const auth = useEnvironmentQuery(
    signInHost !== undefined && instanceId !== undefined
      ? serverEnvironment.providerAuthState({ environmentId: signInHost, input: { instanceId } })
      : null,
  );
  const commands = { reportFailure: false, reportDefect: false };
  const start = useAtomCommand(serverEnvironment.startProviderAuth, commands);
  const cancel = useAtomCommand(serverEnvironment.cancelProviderAuth, commands);
  const [sharePending, setSharePending] = useState(false);
  const [failure, setFailure] = useState<SignInFailure | null>(null);
  if (coordinator === null || fleetClient === null || instanceId === undefined) return null;
  if (!serverConfigs.has(coordinator) || view === null) {
    return input.fleet.error === null
      ? { status: "checking" }
      : { status: "error", retry: input.fleet.refresh };
  }
  if (signInHost === undefined) return null;
  if (auth.error !== null) {
    return {
      status: "error",
      retry: () => {
        input.fleet.refresh();
        auth.refresh();
      },
    };
  }
  if (auth.data === null) return { status: "checking" };
  const hosts = view.agents.find((agent) => agent.key === input.agentKey)?.hosts;
  if (hosts === undefined) return null;
  const plan = fleetSignInPlan({
    coordinator: signInHost,
    instanceId,
    methods: auth.data.methods,
    hosts,
  });
  const targets = plan.kind === "shared" ? plan.targets : [];
  const signedInOn = (target: EnvironmentId) =>
    hosts.find((host) => host.environmentId === target)?.provider?.auth.status === "authenticated";
  const share = (hostsToShare: ReadonlyArray<EnvironmentId>) =>
    plan.kind === "shared" ? operations.start(plan.request, hostsToShare, signInHost) : null;

  // Every way the share does not start says so: a silent nothing is what the fleet showed before.
  const shareWhenDone = (flowId: string | null | undefined) => {
    if (plan.kind !== "shared") return;
    setSharePending(true);
    void runFleet(
      shareWhenSignedIn(fleetClient.rpc, plan, flowId, (_request, hostsToShare) =>
        Effect.promise(async () => (await share(hostsToShare)) ?? null),
      ),
    )
      .then((result) => {
        if (!result.ok) {
          setFailure({
            title: gt`Could not share the sign-in`,
            detail:
              result.message ?? gt`The sign-in finished on one host only. Try sharing it again.`,
          });
        } else if (Option.isNone(result.value)) {
          setFailure({
            title: gt`Sign-in did not finish`,
            detail: gt`Nothing was shared. Sign in again to share it with your hosts.`,
          });
        } else if (result.value.value !== null) {
          setFailure({ title: gt`Could not share the sign-in`, detail: result.value.value });
        }
      })
      .finally(() => setSharePending(false));
  };

  return {
    status: "ready",
    plan,
    signInHost,
    hosts: targets.length,
    signedIn: targets.filter(signedInOn).length,
    signInHostSignedIn: signedInOn(signInHost),
    sharePending,
    failure,
    dismissFailure: () => setFailure(null),
    signingIn:
      auth.data.phase === "starting" ||
      auth.data.phase === "waiting" ||
      auth.data.phase === "verifying",
    cancel: () => {
      const flowId = auth.data?.flowId;
      if (flowId) void cancel({ environmentId: signInHost, input: { instanceId, flowId } });
    },
    signIn: async () => {
      if (plan.kind !== "shared") return;
      setFailure(null);
      const started = await start({
        environmentId: signInHost,
        input: { instanceId, methodId: plan.method.id, interactionKinds: APP_INTERACTION_KINDS },
      });
      if (started._tag === "Success") {
        shareWhenDone(started.value.flowId);
        return;
      }
      if (isAtomCommandInterrupted(started)) return;
      const cause = squashAtomCommandFailure(started);
      setFailure({
        title: gt`Sign-in did not finish`,
        detail:
          cause instanceof Error
            ? (thrownErrorMessage(cause, m) ?? cause.message)
            : gt`Try signing in again.`,
      });
    },
    shareNow: () => {
      if (plan.kind !== "shared") return;
      setFailure(null);
      void share(plan.targets)?.then((reason) => {
        if (reason !== null) setFailure({ title: gt`Could not share the sign-in`, detail: reason });
      });
    },
  };
}
