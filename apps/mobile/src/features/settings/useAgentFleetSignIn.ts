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
import type { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import { useGT } from "gt-react-native";

import * as Dialog from "../../components/ui/Dialog";
import { m } from "../../i18n/messages";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { phoneFleetRpc } from "../connection/fleetClient";
import type { useFleet } from "../connection/useFleetView";
import type { useFleetOperationStarter } from "./FleetOperations";
import { PHONE_INTERACTION_KINDS } from "./providerSignInMethods";

export interface AgentFleetSignIn {
  readonly plan: FleetSignInPlan;
  /** Hosts the plan reaches, and how many of them are signed in already. */
  readonly hosts: number;
  readonly signedIn: number;
  /** Signs in on the coordinator, then shares that sign-in with every host in the plan. */
  readonly signIn: () => Promise<void>;
  /** Called once a sign-in this phone started on the coordinator is running: shares it when done. */
  readonly shareWhenDone: () => void;
  /** Shares the coordinator's sign-in now, with the hosts that miss it. */
  readonly shareNow: () => void;
}

/**
 * How one agent signs in across the fleet from this phone. Null without a fleet coordinator, or
 * when no fleet host reports the agent.
 */
export function useAgentFleetSignIn(input: {
  readonly fleet: ReturnType<typeof useFleet>;
  readonly operations: ReturnType<typeof useFleetOperationStarter>;
  readonly driver: ProviderDriverKind;
  readonly instanceId: ProviderInstanceId | undefined;
}): AgentFleetSignIn | null {
  const gt = useGT();
  const { coordinator, view } = input.fleet;
  const { instanceId, operations } = input;
  const auth = useEnvironmentQuery(
    coordinator !== null && instanceId !== undefined
      ? serverEnvironment.providerAuthState({ environmentId: coordinator, input: { instanceId } })
      : null,
  );
  const start = useAtomCommand(serverEnvironment.startProviderAuth, {
    reportFailure: false,
    reportDefect: false,
  });
  const hosts = view?.model.agents.find((agent) => agent.driver === input.driver)?.hosts;
  if (coordinator === null || instanceId === undefined || hosts === undefined) return null;
  const plan = fleetSignInPlan({ coordinator, instanceId, methods: auth.data?.methods, hosts });
  const targets = plan.kind === "shared" ? plan.targets : [];
  const signedIn = targets.filter(
    (target) =>
      hosts.find((host) => host.environmentId === target)?.provider?.auth.status ===
      "authenticated",
  ).length;

  const shareWhenDone = () => {
    if (plan.kind !== "shared") return;
    void Effect.runPromise(
      shareWhenSignedIn(phoneFleetRpc(), plan, (request, hostsToShare) =>
        Effect.promise(() => operations.startOperation(request, hostsToShare, hostsToShare)),
      ),
    ).catch(() =>
      Dialog.alert(
        gt`Could not share the sign-in`,
        gt`The sign-in finished on one host only. Try sharing it again.`,
      ),
    );
  };

  return {
    plan,
    hosts: targets.length,
    signedIn,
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
