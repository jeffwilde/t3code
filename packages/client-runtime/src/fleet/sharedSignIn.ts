import type {
  EnvironmentId,
  FleetError,
  FleetHostProvider,
  FleetOperationRequest,
  ProviderAuthMethod,
  ProviderAuthState,
  ProviderInstanceId,
} from "@t3tools/contracts";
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
  const shared = (methods ?? []).filter((method) =>
    isFleetWideScope(signInMethodScope(method)),
  );
  return shared.find((method) => method.preferred === true) ?? shared[0];
}

export function fleetSignInPlan(input: {
  readonly coordinator: EnvironmentId;
  readonly instanceId: ProviderInstanceId;
  /** The sign-in methods the coordinator advertises for the instance. */
  readonly methods: ReadonlyArray<ProviderAuthMethod> | undefined;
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
  const method = sharedSignInMethod(input.methods);
  const coordinatorRuns = runs(
    input.hosts.find((host) => host.environmentId === input.coordinator)?.provider,
  );
  const request = method === undefined ? undefined : fleetSignInRequest(input.instanceId, method);
  if (method === undefined || request === undefined || !coordinatorRuns) return { kind: "per-host" };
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

/**
 * True once the sign-in running on `host` succeeds, false when it fails or is cancelled. A state
 * left over from an earlier sign-in is skipped: only the one now running counts.
 */
export const awaitSignIn = (
  rpc: Pick<FleetRpc, "providerAuth">,
  host: EnvironmentId,
  instanceId: ProviderInstanceId,
): Effect.Effect<boolean, FleetError> =>
  rpc.providerAuth.state(host, instanceId).pipe(
    Stream.dropWhile((state) => SETTLED.has(state.phase) || state.phase === "idle"),
    Stream.filter((state) => SETTLED.has(state.phase)),
    Stream.runHead,
    Effect.map((state) => Option.isSome(state) && state.value.phase === "succeeded"),
  );

/**
 * Waits for the sign-in this device started on the plan's host, then shares it: `share` starts the
 * plan's `credential.propagate` for exactly the plan's targets. None when the sign-in did not finish.
 */
export const shareWhenSignedIn = Effect.fn("FleetSignIn.shareWhenSignedIn")(function* <A, E>(
  rpc: Pick<FleetRpc, "providerAuth">,
  plan: Extract<FleetSignInPlan, { kind: "shared" }>,
  share: (
    request: Extract<FleetOperationRequest, { kind: "credential.propagate" }>,
    targets: ReadonlyArray<EnvironmentId>,
  ) => Effect.Effect<A, E>,
) {
  if (!(yield* awaitSignIn(rpc, plan.signInHost, plan.request.instanceId))) {
    return Option.none<A>();
  }
  return Option.some(yield* share(plan.request, plan.targets));
});
