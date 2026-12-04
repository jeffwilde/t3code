import {
  FleetError,
  type EnvironmentId,
  type FleetHostProvider,
  type FleetOperationRequest,
  type ProviderAuthMethod,
  type ProviderAuthState,
  type ProviderInstanceId,
} from "@t3tools/contracts";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";

import type { FleetRpc } from "./index.ts";
import { fleetSignInRequest } from "./models.ts";
import { isFleetWideScope, signInMethodScope } from "./signIn.ts";

/**
 * One sign-in for the whole fleet: it runs on the coordinator, which holds the credential, and a
 * `credential.propagate` then shares it with every other host that runs the agent. An agent whose
 * host offers no shareable method is signed in host by host instead.
 */
export type FleetSignInPlan =
  | {
      readonly kind: "shared";
      readonly signInHost: EnvironmentId;
      readonly method: ProviderAuthMethod;
      readonly request: Extract<FleetOperationRequest, { kind: "credential.propagate" }>;
      /** The coordinator first, then every host that has the agent installed and turned on. */
      readonly targets: ReadonlyArray<EnvironmentId>;
    }
  | { readonly kind: "per-host" };

/** The method a shared sign-in uses: the host's preferred shareable one, else the first. */
export function sharedSignInMethod(
  methods: ReadonlyArray<ProviderAuthMethod> | undefined,
): ProviderAuthMethod | undefined {
  const shared = (methods ?? []).filter((method) => isFleetWideScope(signInMethodScope(method)));
  return shared.find((method) => method.preferred === true) ?? shared[0];
}

export function fleetSignInPlan(input: {
  readonly coordinator: EnvironmentId;
  readonly instanceId: ProviderInstanceId;
  /** The sign-in methods the coordinator advertises for the instance. */
  readonly methods: ReadonlyArray<ProviderAuthMethod> | undefined;
  /** A particular shareable method, such as a route's API key; else the preferred one. */
  readonly methodId?: string | undefined;
  /** Each fleet host and its copy of the agent, as the fleet view lists them. */
  readonly hosts: ReadonlyArray<{
    readonly environmentId: EnvironmentId;
    readonly provider: FleetHostProvider | undefined;
  }>;
}): FleetSignInPlan {
  const runs = (provider: FleetHostProvider | undefined) =>
    provider !== undefined &&
    provider.instanceId === input.instanceId &&
    provider.installed &&
    provider.enabled;
  const method =
    input.methodId === undefined
      ? sharedSignInMethod(input.methods)
      : input.methods?.find(
          (candidate) =>
            candidate.id === input.methodId && isFleetWideScope(signInMethodScope(candidate)),
        );
  const coordinatorRuns = runs(
    input.hosts.find((host) => host.environmentId === input.coordinator)?.provider,
  );
  const request = method === undefined ? undefined : fleetSignInRequest(input.instanceId, method);
  if (method === undefined || request === undefined || !coordinatorRuns)
    return { kind: "per-host" };
  return {
    kind: "shared",
    signInHost: input.coordinator,
    method,
    request,
    targets: [
      input.coordinator,
      ...input.hosts
        .filter((host) => host.environmentId !== input.coordinator && runs(host.provider))
        .map((host) => host.environmentId),
    ],
  };
}

const SETTLED: ReadonlySet<ProviderAuthState["phase"]> = new Set([
  "succeeded",
  "failed",
  "cancelled",
]);

/** How long a sign-in this device started may take before the share gives up and says so. */
export const SIGN_IN_WAIT = Duration.minutes(15);

/**
 * True once the sign-in `flowId` on `host` succeeds, false when it fails or is cancelled. Signing
 * in usually sends the phone to a browser, so its subscription reconnects and first sees the state
 * the flow already reached: that counts. When the flow is gone (its agent was rebuilt, or another
 * sign-in replaced it), the host's own record says whether the agent is now signed in.
 */
export const awaitSignIn = (
  rpc: Pick<FleetRpc, "providerAuth" | "hostRecord">,
  host: EnvironmentId,
  instanceId: ProviderInstanceId,
  flowId: string | null | undefined,
): Effect.Effect<boolean, FleetError> =>
  rpc.providerAuth.state(host, instanceId).pipe(
    Stream.filter((state) =>
      flowId ? state.flowId !== flowId || SETTLED.has(state.phase) : SETTLED.has(state.phase),
    ),
    Stream.runHead,
    Effect.flatMap((state) => {
      if (Option.isSome(state) && (!flowId || state.value.flowId === flowId)) {
        return Effect.succeed(state.value.phase === "succeeded");
      }
      return rpc
        .hostRecord(host, {})
        .pipe(
          Effect.map(
            (record) =>
              record.providers.find((provider) => provider.instanceId === instanceId)?.auth
                .status === "authenticated",
          ),
        );
    }),
    Effect.timeoutOrElse({
      duration: SIGN_IN_WAIT,
      orElse: () =>
        Effect.fail(
          new FleetError({
            reason: "failed",
            detail: "The sign-in did not finish in time, so it was not shared.",
          }),
        ),
    }),
  );

/**
 * Waits for the sign-in this device started on the plan's host, then shares it: `share` starts the
 * plan's `credential.propagate` for exactly the plan's targets. None when the sign-in did not finish.
 */
export const shareWhenSignedIn = Effect.fn("FleetSignIn.shareWhenSignedIn")(function* <A, E>(
  rpc: Pick<FleetRpc, "providerAuth" | "hostRecord">,
  plan: Extract<FleetSignInPlan, { kind: "shared" }>,
  /** The sign-in this device started, as `start` returned it. */
  flowId: string | null | undefined,
  share: (
    request: Extract<FleetOperationRequest, { kind: "credential.propagate" }>,
    targets: ReadonlyArray<EnvironmentId>,
  ) => Effect.Effect<A, E>,
) {
  if (!(yield* awaitSignIn(rpc, plan.signInHost, plan.request.instanceId, flowId))) {
    return Option.none<A>();
  }
  return Option.some(yield* share(plan.request, plan.targets));
});
