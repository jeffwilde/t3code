import type { EnvironmentId, ServerProvider } from "@t3tools/contracts";
import type * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import { Atom, AtomRegistry } from "effect/reactivity";
import * as Stream from "effect/Stream";

import type { EnvironmentRegistry } from "../connection/registry.ts";
import { provideCommandPermissionGuard } from "../state/runtime.ts";
import type { FleetRpc } from "./index.ts";
import { makeEnvironmentFleetRpc, toFleetError } from "./environmentFleetRpc.ts";

type EnvironmentFleetRpcServices = Effect.Services<ReturnType<typeof makeEnvironmentFleetRpc>>;

/**
 * The `FleetRpc` of an app's own environment connections: each call runs in the addressed host's
 * session through the app's connection runtime (one built on `Connection.layer`, which supplies the
 * environment registry and the RPC services), and routes come from the provider snapshots the app
 * already follows (`providers`, e.g. its server state's providers atom).
 */
export function makeRuntimeFleetRpc<R, ER>(options: {
  readonly registry: AtomRegistry.AtomRegistry;
  readonly runtime: Atom.AtomRuntime<R, ER>;
  readonly providers: (
    environmentId: EnvironmentId,
  ) => Atom.Atom<ReadonlyArray<ServerProvider> | null>;
}): FleetRpc {
  const { registry, runtime } = options;
  const providers = (environmentId: EnvironmentId) =>
    AtomRegistry.toStream(registry, options.providers(environmentId)).pipe(
      Stream.filter((value): value is ReadonlyArray<ServerProvider> => value !== null),
    );
  // The connection runtime stays mounted while a call or a subscription uses it.
  const scoped = AtomRegistry.mount(registry, runtime).pipe(
    Effect.andThen(AtomRegistry.getResult(registry, runtime)),
    Effect.flatMap((context) =>
      makeEnvironmentFleetRpc({ providers }).pipe(
        Effect.provideContext(context as unknown as Context.Context<EnvironmentFleetRpcServices>),
      ),
    ),
    Effect.mapError(toFleetError),
  );
  // A guarded call checks the addressed host's session scopes, as the app's own commands do.
  const guarded = provideCommandPermissionGuard(
    runtime as unknown as Atom.AtomRuntime<EnvironmentRegistry, ER>,
    registry,
  );
  const call = <A, E>(use: (rpc: FleetRpc) => Effect.Effect<A, E>) =>
    guarded.effect(Effect.scoped(Effect.flatMap(scoped, use)));
  const follow = <A, E>(use: (rpc: FleetRpc) => Stream.Stream<A, E>) =>
    guarded.stream(Stream.unwrap(Effect.map(scoped, use)));

  return {
    members: (environmentId) => call((rpc) => rpc.members(environmentId)),
    hostRecord: (environmentId, input) => call((rpc) => rpc.hostRecord(environmentId, input)),
    startOperation: (environmentId, input) =>
      call((rpc) => rpc.startOperation(environmentId, input)),
    operation: (environmentId, input) => follow((rpc) => rpc.operation(environmentId, input)),
    respondOperation: (environmentId, input) =>
      call((rpc) => rpc.respondOperation(environmentId, input)),
    cancelOperation: (environmentId, input) =>
      call((rpc) => rpc.cancelOperation(environmentId, input)),
    prepareRepair: (environmentId, input) => call((rpc) => rpc.prepareRepair(environmentId, input)),
    registerApprovalKey: (environmentId, input) =>
      call((rpc) => rpc.registerApprovalKey(environmentId, input)),
    providerAuth: {
      state: (environmentId, instanceId) =>
        follow((rpc) => rpc.providerAuth.state(environmentId, instanceId)),
      start: (environmentId, input) => call((rpc) => rpc.providerAuth.start(environmentId, input)),
      respond: (environmentId, input) =>
        call((rpc) => rpc.providerAuth.respond(environmentId, input)),
      cancel: (environmentId, input) =>
        call((rpc) => rpc.providerAuth.cancel(environmentId, input)),
      complete: (environmentId, input) =>
        call((rpc) => rpc.providerAuth.complete(environmentId, input)),
    },
    burnRoutes: (environmentId, instanceId) =>
      follow((rpc) => rpc.burnRoutes(environmentId, instanceId)),
  };
}
