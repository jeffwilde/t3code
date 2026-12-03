/**
 * FleetTransport - how a coordinator reaches another member. The fleet API over pinned host keys
 * replaces `layerUnlinked` once the trust design's review is recorded; until then hosts in one
 * process reach each other through `layerInProcess`, which the fleet tests use.
 *
 * @module FleetTransport
 */
import {
  FleetError,
  type EnvironmentId,
  type FleetCredentialOffer,
  type FleetCredentialOfferResult,
  type FleetHostRecord,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import type { FleetApprovalPayload } from "./fleetApproval.ts";
import type { FleetStepResult } from "./FleetLedger.ts";

/** What a coordinator carries to a member: an owner approval, or a proposal in automatic mode. */
export type FleetDeliveryMessage =
  | {
      readonly _tag: "approval";
      readonly approval: string;
      /** A credential sealed to this one recipient; never stored with the operation. */
      readonly envelope?: string | undefined;
    }
  | { readonly _tag: "proposal"; readonly payload: FleetApprovalPayload };

/** What one member serves the others; `from` is the caller as the channel established it. */
export interface FleetPeerEndpoint {
  readonly deliver: (
    message: FleetDeliveryMessage,
    from: EnvironmentId,
  ) => Effect.Effect<FleetStepResult, FleetError>;
  readonly hostRecord: Effect.Effect<FleetHostRecord, FleetError>;
  readonly offer: (
    offer: FleetCredentialOffer,
    from: EnvironmentId,
  ) => Effect.Effect<FleetCredentialOfferResult, FleetError>;
}

export class FleetTransport extends Context.Service<
  FleetTransport,
  {
    readonly deliver: (
      target: EnvironmentId,
      message: FleetDeliveryMessage,
    ) => Effect.Effect<FleetStepResult, FleetError>;
    readonly readHostRecord: (target: EnvironmentId) => Effect.Effect<FleetHostRecord, FleetError>;
    readonly offer: (
      target: EnvironmentId,
      offer: FleetCredentialOffer,
    ) => Effect.Effect<FleetCredentialOfferResult, FleetError>;
  }
>()("t3/fleet/FleetTransport") {}

export const unreachable = new FleetError({
  reason: "unavailable",
  detail: "The host did not answer.",
});

/** Hosts sharing one process. A host taken down answers nothing until it is brought back. */
export class InProcessFleetNetwork {
  private readonly endpoints = new Map<EnvironmentId, FleetPeerEndpoint>();
  private readonly down = new Set<EnvironmentId>();

  register(environmentId: EnvironmentId, endpoint: FleetPeerEndpoint): void {
    this.endpoints.set(environmentId, endpoint);
  }

  setDown(environmentId: EnvironmentId, down: boolean): void {
    if (down) this.down.add(environmentId);
    else this.down.delete(environmentId);
  }

  endpoint(environmentId: EnvironmentId): FleetPeerEndpoint | undefined {
    return this.down.has(environmentId) ? undefined : this.endpoints.get(environmentId);
  }
}

export const layerInProcess = (network: InProcessFleetNetwork, self: EnvironmentId) =>
  Layer.succeed(
    FleetTransport,
    FleetTransport.of({
      deliver: Effect.fn("FleetTransport.inProcess.deliver")(function* (
        target: EnvironmentId,
        message: FleetDeliveryMessage,
      ) {
        const endpoint = network.endpoint(target);
        if (endpoint === undefined) return yield* unreachable;
        return yield* endpoint.deliver(message, self);
      }),
      readHostRecord: Effect.fn("FleetTransport.inProcess.readHostRecord")(function* (
        target: EnvironmentId,
      ) {
        const endpoint = network.endpoint(target);
        if (endpoint === undefined) return yield* unreachable;
        return yield* endpoint.hostRecord;
      }),
      offer: Effect.fn("FleetTransport.inProcess.offer")(function* (
        target: EnvironmentId,
        offer: FleetCredentialOffer,
      ) {
        const endpoint = network.endpoint(target);
        if (endpoint === undefined) return yield* unreachable;
        return yield* endpoint.offer(offer, self);
      }),
    }),
  );

/** Without fleet links a host reaches no other member. */
export const layerUnlinked = Layer.succeed(
  FleetTransport,
  FleetTransport.of({
    deliver: Effect.fn("FleetTransport.unlinked.deliver")(function* () {
      return yield* unreachable;
    }),
    readHostRecord: Effect.fn("FleetTransport.unlinked.readHostRecord")(function* () {
      return yield* unreachable;
    }),
    offer: Effect.fn("FleetTransport.unlinked.offer")(function* () {
      return yield* unreachable;
    }),
  }),
);
