/**
 * FleetTransport - how a coordinator reaches another member: `layerHttp` is the fleet API over
 * pinned host keys, `layerInProcess` joins test hosts in one process, `layerUnlinked` reaches none.
 *
 * @module FleetTransport
 */
import {
  FleetCredentialBrokerResult as FleetCredentialBrokerResultSchema,
  FleetCredentialOfferResult as FleetCredentialOfferResultSchema,
  FleetError,
  FleetHostRecord as FleetHostRecordSchema,
  FleetOperationHost,
  type EnvironmentId,
  type FleetCredentialBrokerRequest,
  type FleetCredentialBrokerResult,
  type FleetCredentialOffer,
  type FleetCredentialOfferResult,
  type FleetHostRecord,
} from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import type * as Schema from "effect/Schema";
import * as HttpBody from "effect/http/HttpBody";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";

import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import { signFleetRequest } from "./fleetCrypto.ts";
import * as FleetHostKeys from "./FleetHostKeys.ts";
import * as FleetMembership from "./FleetMembership.ts";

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
  readonly broker: (
    request: FleetCredentialBrokerRequest,
    from: EnvironmentId,
  ) => Effect.Effect<FleetCredentialBrokerResult, FleetError>;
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
    /** Asks a custodian for a short-lived token, sealed to this host (trust design 7.6). */
    readonly broker: (
      custodian: EnvironmentId,
      request: FleetCredentialBrokerRequest,
    ) => Effect.Effect<FleetCredentialBrokerResult, FleetError>;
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
      broker: Effect.fn("FleetTransport.inProcess.broker")(function* (
        custodian: EnvironmentId,
        request: FleetCredentialBrokerRequest,
      ) {
        const endpoint = network.endpoint(custodian);
        if (endpoint === undefined) return yield* unreachable;
        return yield* endpoint.broker(request, self);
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
    broker: Effect.fn("FleetTransport.unlinked.broker")(function* () {
      return yield* unreachable;
    }),
  }),
);

const unpinnedTarget = new FleetError({
  reason: "unavailable",
  detail: "This host has not pinned that member.",
});

const FLEET_PATHS = {
  deliver: "/api/fleet/operation/deliver",
  hostRecord: "/api/fleet/host-record",
  offer: "/api/fleet/credential/offer",
  broker: "/api/fleet/credential/broker",
} as const;

/**
 * The fleet API over HTTP: each request goes to the origin this host pinned for the member,
 * signed with this host's signing key (trust design 3.1). Never a session or bearer token.
 */
export const layerHttp = Layer.effect(
  FleetTransport,
  Effect.gen(function* () {
    const client = (yield* HttpClient.HttpClient).pipe(HttpClient.filterStatusOk);
    const membership = yield* FleetMembership.FleetMembership;
    const hostKeys = yield* FleetHostKeys.FleetHostKeys;
    const environment = yield* ServerEnvironment.ServerEnvironment;

    const call = Effect.fn("FleetTransport.http.call")(function* <A>(
      target: EnvironmentId,
      path: string,
      payload: unknown,
      schema: Schema.Codec<A, unknown>,
    ) {
      const member = yield* membership.member(target);
      if (Option.isNone(member)) return yield* unpinnedTarget;
      const htu = new URL(path, member.value.origin).toString();
      // @effect-diagnostics-next-line globalJsonInEffect:off -- the proof signs these exact bytes.
      const body = JSON.stringify(payload);
      const proof = signFleetRequest({
        key: hostKeys.keys.signing,
        iss: yield* environment.getEnvironmentId,
        aud: target,
        htm: "POST",
        htu,
        body,
        nowSeconds: Math.floor((yield* Clock.currentTimeMillis) / 1_000),
      });
      const response = yield* client
        .execute(
          HttpClientRequest.post(htu).pipe(
            HttpClientRequest.setHeader("t3-fleet-proof", proof),
            HttpClientRequest.setBody(HttpBody.text(body, "application/json")),
          ),
        )
        .pipe(Effect.mapError(() => unreachable));
      return yield* HttpClientResponse.schemaBodyJson(schema)(response).pipe(
        Effect.mapError(
          () => new FleetError({ reason: "failed", detail: "The member's answer was not valid." }),
        ),
      );
    });

    return FleetTransport.of({
      deliver: Effect.fn("FleetTransport.http.deliver")(function* (
        target: EnvironmentId,
        message: FleetDeliveryMessage,
      ) {
        const request =
          message._tag === "approval"
            ? {
                approval: message.approval,
                ...(message.envelope === undefined ? {} : { envelope: message.envelope }),
              }
            : {
                proposal: {
                  ...message.payload,
                  body: { ...message.payload.body, kind: message.payload.kind },
                  proposedBy: { environmentId: yield* environment.getEnvironmentId },
                },
              };
        const host = yield* call(target, FLEET_PATHS.deliver, request, FleetOperationHost);
        return {
          phase: host.phase,
          ...(host.reason === undefined ? {} : { reason: host.reason }),
          ...(host.detail === undefined ? {} : { detail: host.detail }),
        } satisfies FleetStepResult;
      }),
      readHostRecord: Effect.fn("FleetTransport.http.readHostRecord")(function* (
        target: EnvironmentId,
      ) {
        return yield* call(target, FLEET_PATHS.hostRecord, {}, FleetHostRecordSchema);
      }),
      offer: Effect.fn("FleetTransport.http.offer")(function* (
        target: EnvironmentId,
        offer: FleetCredentialOffer,
      ) {
        return yield* call(target, FLEET_PATHS.offer, offer, FleetCredentialOfferResultSchema);
      }),
      broker: Effect.fn("FleetTransport.http.broker")(function* (
        custodian: EnvironmentId,
        request: FleetCredentialBrokerRequest,
      ) {
        return yield* call(
          custodian,
          FLEET_PATHS.broker,
          request,
          FleetCredentialBrokerResultSchema,
        );
      }),
    });
  }),
);
