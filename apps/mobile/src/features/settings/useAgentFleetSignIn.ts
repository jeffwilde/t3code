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
import type { ProviderInstanceId } from "@t3tools/contracts";
import { useAtomValue } from "@effect/atom-react";
import * as Effect from "effect/Effect";
import { useGT } from "gt-react-native";
import { useState } from "react";

import * as Dialog from "../../components/ui/Dialog";
import { m } from "../../i18n/messages";
import { useEnvironmentQuery } from "../../state/query";
import { environmentServerConfigsAtom, serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { phoneFleetRpc } from "../connection/fleetClient";
import type { useFleet } from "../connection/useFleetView";
import type { useFleetOperationStarter } from "./FleetOperations";
import { PHONE_INTERACTION_KINDS } from "./providerSignInMethods";

export type AgentFleetSignIn =
  /** The fleet, or the coordinator's sign-in methods, are still loading. */
  | { readonly status: "checking" }
  | { readonly status: "error"; readonly retry: () => void }
  | {
      readonly status: "ready";
      readonly plan: FleetSignInPlan;
      /** Hosts the plan reaches, and how many of them are signed in already. */
      readonly hosts: number;
      readonly signedIn: number;
      /** A sign-in is shared from the coordinator, so sharing needs it signed in there. */
      readonly coordinatorSignedIn: boolean;
      /** A sign-in is running on the coordinator; its steps show under the sign-in button. */
      readonly signingIn: boolean;
      /** A sign-in this phone started is waiting to be shared once it finishes. */
      readonly sharePending: boolean;
      readonly cancel: () => void;
      /** Signs in on the coordinator, then shares that sign-in with every host in the plan. */
      readonly signIn: () => Promise<void>;
      /** Called once a sign-in this phone started on the coordinator runs: shares it when done. */
      readonly shareWhenDone: () => void;
      /** Shares the coordinator's sign-in now, with the hosts that miss it. */
      readonly shareNow: () => void;
    };

/**
 * How one agent signs in across the fleet from this phone. Null without a fleet coordinator, or
 * when no fleet host runs the agent. Sign-in state comes from the live fleet view, the same
 * snapshots the agent's rows draw.
 */
export function useAgentFleetSignIn(input: {
  readonly fleet: ReturnType<typeof useFleet>;
  readonly operations: ReturnType<typeof useFleetOperationStarter>;
  readonly agentKey: string;
  readonly instanceId: ProviderInstanceId | undefined;
}): AgentFleetSignIn | null {
  const gt = useGT();
  const { coordinator, view } = input.fleet;
  const { instanceId, operations } = input;
  const serverConfigs = useAtomValue(environmentServerConfigsAtom);
  // Only an agent whose host runs a sign-in has sign-in state to ask for; asking for any other
  // fails on the host ("does not support sign-in").
  const coordinatorConfig = coordinator === null ? undefined : serverConfigs.get(coordinator);
  const coordinatorProvider = coordinatorConfig?.providers.find(
    (provider) => provider.instanceId === instanceId,
  );
  const signsIn = coordinatorProvider?.setup?.canAuthenticate === true;
  const auth = useEnvironmentQuery(
    coordinator !== null && instanceId !== undefined && signsIn
      ? serverEnvironment.providerAuthState({ environmentId: coordinator, input: { instanceId } })
      : null,
  );
  const start = useAtomCommand(serverEnvironment.startProviderAuth, {
    reportFailure: false,
    reportDefect: false,
  });
  const [sharePending, setSharePending] = useState(false);
  const cancel = useAtomCommand(serverEnvironment.cancelProviderAuth, {
    reportFailure: false,
    reportDefect: false,
  });
  if (coordinator === null || instanceId === undefined) return null;
  if (coordinatorConfig === undefined || coordinatorConfig === null) return { status: "checking" };
  if (!signsIn) return null;
  if (input.fleet.error !== null || auth.error !== null) {
    return {
      status: "error",
      retry: () => {
        input.fleet.refresh();
        auth.refresh();
      },
    };
  }
  if (view === null || auth.data === null) return { status: "checking" };
  const hosts = view.model.agents.find((agent) => agent.key === input.agentKey)?.hosts;
  if (hosts === undefined) return null;
  const plan = fleetSignInPlan({ coordinator, instanceId, methods: auth.data.methods, hosts });
  const targets = plan.kind === "shared" ? plan.targets : [];
  const signedInOn = (target: (typeof targets)[number]) =>
    hosts.find((host) => host.environmentId === target)?.provider?.auth.status === "authenticated";
  const signedIn = targets.filter(signedInOn).length;

  const shareWhenDone = () => {
    if (plan.kind !== "shared") return;
    setSharePending(true);
    void Effect.runPromise(
      shareWhenSignedIn(phoneFleetRpc(), plan, (request, hostsToShare) =>
        Effect.promise(() => operations.startOperation(request, hostsToShare, hostsToShare)),
      ),
    )
      .catch(() =>
        Dialog.alert(
          gt`Could not share the sign-in`,
          gt`The sign-in finished on one host only. Try sharing it again.`,
        ),
      )
      .finally(() => setSharePending(false));
  };

  return {
    status: "ready",
    plan,
    hosts: targets.length,
    signedIn,
    coordinatorSignedIn: signedInOn(coordinator),
    sharePending,
    signingIn:
      auth.data.phase === "starting" ||
      auth.data.phase === "waiting" ||
      auth.data.phase === "verifying",
    cancel: () => {
      const flowId = auth.data?.flowId;
      if (flowId) void cancel({ environmentId: coordinator, input: { instanceId, flowId } });
    },
    signIn: async () => {
      if (plan.kind !== "shared") return;
      const started = await start({
        environmentId: coordinator,
        input: { instanceId, methodId: plan.method.id, interactionKinds: PHONE_INTERACTION_KINDS },
      });
      if (started._tag === "Success") {
        shareWhenDone();
        return;
      }
      if (isAtomCommandInterrupted(started)) return;
      const failure = squashAtomCommandFailure(started);
      Dialog.alert(
        gt`Sign-in did not finish.`,
        failure instanceof Error ? (errorDisplayMessage(failure, m) ?? failure.message) : "",
      );
    },
    shareWhenDone,
    shareNow: () => {
      if (plan.kind !== "shared") return;
      void operations.startOperation(plan.request, plan.targets, plan.targets);
    },
  };
}
