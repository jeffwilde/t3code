import {
  FleetError,
  WS_METHODS,
  type EnvironmentId,
  type ProviderBurnRoute,
  type ProviderInstanceId,
  type ServerProvider,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import type * as EnvironmentSupervisor from "../connection/supervisor.ts";
import * as Stream from "effect/Stream";

import { EnvironmentRegistry } from "../connection/registry.ts";
import { requestGuarded, subscribe } from "../rpc/client.ts";
import type { FleetRpc } from "./index.ts";

// What a session-bound call needs once the registry supplies the host's supervisor.
type CallServices = Exclude<
  Effect.Services<ReturnType<typeof requestGuarded>>,
  EnvironmentSupervisor.EnvironmentSupervisor
>;

/** A host's provider snapshots, as the client already follows them (its server-config stream). */
export type ProviderSnapshots = (
  environmentId: EnvironmentId,
) => Stream.Stream<ReadonlyArray<ServerProvider>, unknown>;

const tagOf = (error: unknown) =>
  typeof error === "object" && error !== null && "_tag" in error ? error._tag : undefined;

const messageOf = (error: unknown) =>
  error instanceof Error && error.message.length > 0 ? error.message : "The host did not answer.";

/** Every failure a client draws for a fleet call, in the one shape the fleet layer uses. */
export function toFleetError(error: unknown): FleetError {
  switch (tagOf(error)) {
    case "FleetError":
      return error as FleetError;
    case "EnvironmentAuthorizationError":
      return new FleetError({ reason: "refused", detail: messageOf(error) });
    case "ProviderSetupError":
      return new FleetError({ reason: "failed", detail: messageOf(error) });
    default:
      return new FleetError({ reason: "unavailable", detail: messageOf(error) });
  }
}

/** The routes one instance reports in its usage limits. */
export function providerBurnRoutes(
  providers: ReadonlyArray<ServerProvider>,
  instanceId: ProviderInstanceId,
): ReadonlyArray<ProviderBurnRoute> {
  return (
    providers.find((provider) => provider.instanceId === instanceId)?.usageLimits?.routes ?? []
  );
}

/**
 * The `FleetRpc` of the hosts this client holds sessions to. Calls run in the addressed host's
 * session; routes come from the provider snapshots the client already follows, so no second
 * server-config stream opens.
 */
export const makeEnvironmentFleetRpc = Effect.fn("EnvironmentFleetRpc.make")(function* (options: {
  readonly providers: ProviderSnapshots;
}) {
  const registry = yield* EnvironmentRegistry;
  const context = yield* Effect.context<CallServices>();

  const call = <A, E>(
    environmentId: EnvironmentId,
    effect: Effect.Effect<A, E, EnvironmentSupervisor.EnvironmentSupervisor | CallServices>,
  ): Effect.Effect<A, FleetError> =>
    registry
      .run(environmentId, effect)
      .pipe(Effect.mapError(toFleetError), Effect.provideContext(context));
  const follow = <A, E>(
    environmentId: EnvironmentId,
    stream: Stream.Stream<A, E, EnvironmentSupervisor.EnvironmentSupervisor | CallServices>,
  ): Stream.Stream<A, FleetError> =>
    registry
      .runStream(environmentId, stream)
      .pipe(Stream.mapError(toFleetError), Stream.provideContext(context));

  const rpc: FleetRpc = {
    members: (environmentId) => call(environmentId, requestGuarded(WS_METHODS.fleetMembers, {})),
    hostRecord: (environmentId, input) =>
      call(environmentId, requestGuarded(WS_METHODS.fleetHostRecord, input)),
    startOperation: (environmentId, input) =>
      call(environmentId, requestGuarded(WS_METHODS.fleetOperationStart, input)),
    operation: (environmentId, input) =>
      follow(environmentId, subscribe(WS_METHODS.fleetOperationSubscribe, input)),
    respondOperation: (environmentId, input) =>
      call(environmentId, requestGuarded(WS_METHODS.fleetOperationRespond, input)),
    cancelOperation: (environmentId, input) =>
      call(environmentId, requestGuarded(WS_METHODS.fleetOperationCancel, input)),
    prepareRepair: (environmentId, input) =>
      call(environmentId, requestGuarded(WS_METHODS.fleetRepairPrepare, input)),
    registerApprovalKey: (environmentId, input) =>
      call(environmentId, requestGuarded(WS_METHODS.fleetApprovalKeyRegister, input)),
    providerAuth: {
      state: (environmentId, instanceId) =>
        follow(environmentId, subscribe(WS_METHODS.providerAuthSubscribe, { instanceId })),
      start: (environmentId, input) =>
        call(environmentId, requestGuarded(WS_METHODS.providerAuthStart, input)),
      respond: (environmentId, input) =>
        call(environmentId, requestGuarded(WS_METHODS.providerAuthRespond, input)),
      cancel: (environmentId, input) =>
        call(environmentId, requestGuarded(WS_METHODS.providerAuthCancel, input)),
      complete: (environmentId, input) =>
        call(environmentId, requestGuarded(WS_METHODS.providerAuthComplete, input)),
    },
    burnRoutes: (environmentId, instanceId) =>
      options.providers(environmentId).pipe(
        Stream.map((providers) => providerBurnRoutes(providers, instanceId)),
        Stream.changesWith((left, right) => JSON.stringify(left) === JSON.stringify(right)),
        Stream.mapError(toFleetError),
      ),
  };
  return rpc;
});
