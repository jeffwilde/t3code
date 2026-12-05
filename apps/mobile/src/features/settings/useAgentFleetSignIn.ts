import {
  fleetSignInPlan,
  shareWhenSignedIn,
  type FleetSignInPlan,
} from "@t3tools/client-runtime/fleet";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId, ProviderInstanceId } from "@t3tools/contracts";
import { useAtomValue } from "@effect/atom-react";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { useGT } from "gt-react-native";
import { useState } from "react";

import { m } from "../../i18n/messages";
import { useEnvironmentQuery } from "../../state/query";
import { environmentServerConfigsAtom, serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { phoneFleetRpc } from "../connection/fleetClient";
import type { useFleet } from "../connection/useFleetView";
import type { useFleetOperationStarter } from "./FleetOperations";
import { PHONE_INTERACTION_KINDS } from "./providerSignInMethods";
import { openSignInPageWhenReady } from "./signInPageAutoOpen";

export type AgentFleetSignIn =
  /** The fleet, or the coordinator's sign-in methods, are still loading. */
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
      /** A sign-in is shared from the coordinator, so sharing needs it signed in there. */
      readonly coordinatorSignedIn: boolean;
      /** A sign-in is running on the coordinator; its steps show under the sign-in button. */
      readonly signingIn: boolean;
      /** A sign-in this phone started is waiting to be shared once it finishes. */
      readonly sharePending: boolean;
      /** Why the last sign-in or share did not finish, said where it was started. */
      readonly failure: string | null;
      readonly cancel: () => void;
      /** Signs in on the coordinator, then shares that sign-in with every host in the plan. */
      readonly signIn: () => Promise<void>;
      /** Called once a sign-in this phone started runs, with its flow: shares it when done. */
      readonly shareWhenDone: (flowId: string | null | undefined) => void;
      /** Shares the coordinator's sign-in now, with the hosts that miss it. */
      readonly shareNow: () => void;
    };

/**
 * How one agent signs in across the fleet from this phone; null when no host it follows can. The
 * sign-in runs on the coordinator if it runs the agent, else the first host that does, and that
 * host starts the share, since it holds the credential.
 */
export function useAgentFleetSignIn(input: {
  readonly fleet: ReturnType<typeof useFleet>;
  readonly operations: ReturnType<typeof useFleetOperationStarter>;
  readonly agentKey: string;
  readonly instanceId: ProviderInstanceId | undefined;
  /** Sign in with this method, such as a route's API key, instead of the agent's own sign-in. */
  readonly methodId?: string | undefined;
}): AgentFleetSignIn | null {
  const gt = useGT();
  const { coordinator, view } = input.fleet;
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
          ...(view?.model.hosts ?? [])
            .map(({ member }) => member.environmentId)
            .filter((environmentId) => environmentId !== coordinator),
        ];
  const signInHost = candidates.find(signsInOn);
  const auth = useEnvironmentQuery(
    signInHost !== undefined && instanceId !== undefined
      ? serverEnvironment.providerAuthState({ environmentId: signInHost, input: { instanceId } })
      : null,
  );
  const start = useAtomCommand(serverEnvironment.startProviderAuth, {
    reportFailure: false,
    reportDefect: false,
  });
  const [sharePending, setSharePending] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const cancel = useAtomCommand(serverEnvironment.cancelProviderAuth, {
    reportFailure: false,
    reportDefect: false,
  });
  if (coordinator === null || instanceId === undefined) return null;
  const coordinatorConfig = serverConfigs.get(coordinator);
  if (coordinatorConfig === undefined || coordinatorConfig === null || view === null) {
    return { status: "checking" };
  }
  if (signInHost === undefined) return null;
  if (input.fleet.error !== null || auth.error !== null) {
    return {
      status: "error",
      retry: () => {
        input.fleet.refresh();
        auth.refresh();
      },
    };
  }
  if (auth.data === null) return { status: "checking" };
  const hosts = view.model.agents.find((agent) => agent.key === input.agentKey)?.hosts;
  if (hosts === undefined) return null;
  const plan = fleetSignInPlan({
    coordinator: signInHost,
    instanceId,
    methods: auth.data.methods,
    methodId: input.methodId,
    hosts,
  });
  const targets = plan.kind === "shared" ? plan.targets : [];
  const signedInOn = (target: (typeof targets)[number]) =>
    hosts.find((host) => host.environmentId === target)?.provider?.auth.status === "authenticated";
  const signedIn = targets.filter(signedInOn).length;
  const share = (
    request: Parameters<typeof operations.startOperation>[0],
    hostsToShare: ReadonlyArray<EnvironmentId>,
  ) =>
    operations
      .startOperation(request, hostsToShare, hostsToShare, signInHost, setFailure)
      .then((started) => started !== false);

  // Every way the share does not start says so: a silent nothing is what the fleet showed.
  const shareWhenDone = (flowId: string | null | undefined) => {
    if (plan.kind !== "shared") return;
    setSharePending(true);
    void Effect.runPromise(
      shareWhenSignedIn(phoneFleetRpc(), plan, flowId, (request, hostsToShare) =>
        Effect.promise(() => share(request, hostsToShare)),
      ),
    )
      .then((shared) => {
        if (Option.isNone(shared)) setFailure(gt`Sign-in didn't finish. Nothing was shared.`);
      })
      .catch((error: unknown) =>
        setFailure(
          error instanceof Error && error.message.length > 0
            ? error.message
            : gt`The sign-in finished on one host only. Try sharing it again.`,
        ),
      )
      .finally(() => setSharePending(false));
  };

  return {
    status: "ready",
    plan,
    signInHost,
    hosts: targets.length,
    signedIn,
    coordinatorSignedIn: signedInOn(signInHost),
    sharePending,
    failure,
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
        input: { instanceId, methodId: plan.method.id, interactionKinds: PHONE_INTERACTION_KINDS },
      });
      if (started._tag === "Success") {
        openSignInPageWhenReady(started.value.flowId);
        shareWhenDone(started.value.flowId);
        return;
      }
      if (isAtomCommandInterrupted(started)) return;
      const cause = squashAtomCommandFailure(started);
      setFailure(
        cause instanceof Error
          ? (errorDisplayMessage(cause, m) ?? cause.message)
          : gt`Sign-in didn't finish. Nothing was shared.`,
      );
    },
    shareWhenDone,
    shareNow: () => {
      if (plan.kind !== "shared") return;
      void share(plan.request, plan.targets);
    },
  };
}
