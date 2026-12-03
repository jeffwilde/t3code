// Browser tests render with `await using`, so they drive the scripted fleet through promises,
// like the app helpers in apps/web/test. Unit tests use @effect/vitest instead.
import type { FleetRpc } from "@t3tools/client-runtime/fleet";
import { makeFakeFleetRpc } from "@t3tools/client-runtime/fleet/testing/fake-fleet-rpc";
import type {
  EnvironmentId,
  FleetOperation,
  FleetOperationRequest,
  FleetRepairPrepareResult,
  ProviderInstanceId,
} from "@t3tools/contracts";
import { FAKE_FLEET_ALPHA } from "@t3tools/shared/fleetFixtures";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";

import { makeWebFleetPlatform, type FleetClient } from "../fleetClient";

export interface FakeFleetClient {
  readonly rpc: FleetRpc;
  readonly client: FleetClient;
  /** What this device signed, in order. */
  readonly approvals: Array<{
    readonly request: FleetOperationRequest;
    readonly hosts: ReadonlyArray<EnvironmentId> | undefined;
  }>;
  /** Repairs the app was asked to start. */
  readonly launched: Array<FleetRepairPrepareResult>;
}

export async function fakeFleetClient(open: Pick<Window, "open"> = { open: () => null }) {
  const rpc = await Effect.runPromise(makeFakeFleetRpc);
  const approvals: FakeFleetClient["approvals"] = [];
  const launched: FakeFleetClient["launched"] = [];
  const { platform, reserveTab } = makeWebFleetPlatform(open);
  const client: FleetClient = {
    rpc,
    platform,
    reserveTab,
    approve: (request, hosts) =>
      Effect.sync(() => {
        approvals.push({ request, hosts });
        return { approval: "signed-by-this-device" };
      }),
    launchRepair: (prepared) => Effect.sync(() => void launched.push(prepared)),
  };
  return { rpc, client, approvals, launched } satisfies FakeFleetClient;
}

export function startFakeOperation(rpc: FleetRpc, request: FleetOperationRequest) {
  return Effect.runPromise(
    rpc.startOperation(FAKE_FLEET_ALPHA, { request, proof: { approval: "start" } }),
  ) satisfies Promise<FleetOperation>;
}

/** The provider's page finishing a step of a sign-in host alpha runs: the host moves on alone. */
export function signInPageFinishes(
  rpc: FleetRpc,
  instanceId: ProviderInstanceId,
  interactionId: string,
) {
  return Effect.runPromise(
    Effect.gen(function* () {
      const state = Option.getOrThrow(
        yield* Stream.runHead(rpc.providerAuth.state(FAKE_FLEET_ALPHA, instanceId)),
      );
      yield* rpc.providerAuth.respond(FAKE_FLEET_ALPHA, {
        instanceId,
        flowId: state.flowId!,
        interactionId,
        response: { type: "browser", action: "accept" },
      });
    }),
  );
}

/** The same for a sign-in the coordinator runs inside a fleet operation. */
export function operationPageFinishes(rpc: FleetRpc, operationId: string, interactionId: string) {
  return Effect.runPromise(
    rpc.respondOperation(FAKE_FLEET_ALPHA, {
      operationId,
      environmentId: FAKE_FLEET_ALPHA,
      interactionId,
      response: { type: "provider-auth", response: { type: "browser", action: "accept" } },
    }),
  );
}
