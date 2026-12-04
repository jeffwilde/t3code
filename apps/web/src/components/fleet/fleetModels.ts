import {
  fleetViewModel,
  useFleetOperation as fleetOperation,
  useProviderSignIn as providerSignIn,
  type FleetOperationModel,
  type FleetViewModel,
  type ProviderSignIn,
} from "@t3tools/client-runtime/fleet";
import type {
  EnvironmentId,
  FleetMember,
  FleetOperation,
  FleetOperationRequest,
  ProviderAuthState,
  ProviderInstanceId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import type { AsyncResult } from "effect/reactivity";
import { Atom } from "effect/reactivity";

import type { FleetClient } from "./fleetClient";

// A stream atom also fails with NoSuchElementError when the stream ends before its first value.
type StateAtom<A> = Atom.Atom<AsyncResult.AsyncResult<A, unknown>>;

// One model and one state atom per client and subject, so every render shares a subscription.
const models = new WeakMap<FleetClient, Map<string, unknown>>();

function cached<T>(client: FleetClient, key: string, make: () => T): T {
  let byKey = models.get(client);
  if (byKey === undefined) {
    byKey = new Map();
    models.set(client, byKey);
  }
  if (!byKey.has(key)) byKey.set(key, make());
  return byKey.get(key) as T;
}

export function signInModel(
  client: FleetClient,
  environmentId: EnvironmentId,
  instanceId: ProviderInstanceId,
): { readonly signIn: ProviderSignIn; readonly state: StateAtom<ProviderAuthState> } {
  return cached(client, `sign-in\u0000${environmentId}\u0000${instanceId}`, () => {
    const signIn = providerSignIn(client.rpc, client.platform, environmentId, instanceId);
    return { signIn, state: Atom.make(signIn.state) };
  });
}

export function operationModel(
  client: FleetClient,
  coordinator: EnvironmentId,
  operationId: string,
): { readonly operation: FleetOperationModel; readonly state: StateAtom<FleetOperation> } {
  return cached(client, `operation\u0000${coordinator}\u0000${operationId}`, () => {
    const operation = fleetOperation(client.rpc, coordinator, operationId);
    return { operation, state: Atom.make(operation.state) };
  });
}

/** Members as the coordinator knows them, with each one's last published record. */
export function fleetViewAtom(
  client: FleetClient,
  coordinator: EnvironmentId,
): Atom.Atom<
  AsyncResult.AsyncResult<
    { readonly members: ReadonlyArray<FleetMember>; readonly view: FleetViewModel },
    unknown
  >
> {
  return cached(client, `view\u0000${coordinator}`, () =>
    Atom.make(
      Effect.gen(function* () {
        const { members } = yield* client.rpc.members(coordinator);
        const records = yield* Effect.forEach(
          members,
          (member) =>
            client.rpc
              .hostRecord(coordinator, { environmentId: member.environmentId })
              .pipe(Effect.option),
          { concurrency: "unbounded" },
        );
        return { members, view: fleetViewModel(members, records.flatMap(Option.toArray)) };
      }),
    ),
  );
}

/** Signs exactly this request for these hosts, then hands it to the coordinator. */
export function startFleetOperation(
  client: FleetClient,
  coordinator: EnvironmentId,
  request: FleetOperationRequest,
  hosts?: ReadonlyArray<EnvironmentId>,
) {
  return client.approve(request, hosts, undefined, coordinator).pipe(
    Effect.flatMap((proof) =>
      client.rpc.startOperation(coordinator, {
        request,
        proof,
        ...(hosts === undefined ? {} : { hosts }),
      }),
    ),
  );
}
