import {
  EnvironmentHttpApi,
  EnvironmentHttpForbiddenError,
  EnvironmentHttpInternalServerError,
  EnvironmentHttpUnauthorizedError,
  EnvironmentId,
  FleetError,
  type FleetOperationHost,
} from "@t3tools/contracts";
import { computeDpopJwkThumbprint } from "@t3tools/shared/dpop";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import { HttpServerRequest } from "effect/http";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";

import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import { requestUrl } from "../requestUrl.ts";
import { verifyFleetRequest } from "./fleetCrypto.ts";
import * as FleetCredentials from "./FleetCredentials.ts";
import * as FleetDelivery from "./FleetDelivery.ts";
import * as FleetHostRecords from "./FleetHostRecords.ts";
import * as FleetMembership from "./FleetMembership.ts";

export const FLEET_PROOF_HEADER = "t3-fleet-proof";

const refuse = () =>
  Effect.fail(
    new EnvironmentHttpForbiddenError({ message: "This host does not accept fleet links yet." }),
  );

/**
 * Host-to-host fleet API. Every host refuses it, before reading any credential, until the server
 * provides the fleet core; `layerLive` is the fleet core's handler.
 */
export const layer = HttpApiBuilder.group(EnvironmentHttpApi, "fleet", (handlers) =>
  handlers
    .handle("hostRecordRead", refuse)
    .handle("operationDeliver", refuse)
    .handle("credentialOffer", refuse)
    .handle("credentialBroker", refuse),
);

/** Per minute. Pinned members never share a budget with callers anyone can be (trust design 3.2). */
export const FLEET_BUDGETS = { pinned: 600, unpinned: 30 } as const;
const WINDOW_MS = 60_000;

type Caller = { readonly _tag: "pinned"; readonly id: EnvironmentId } | { readonly _tag: "unpinned" };

const forbidden = (message: string) => new EnvironmentHttpForbiddenError({ message });
const unauthorized = (message: string) => new EnvironmentHttpUnauthorizedError({ message });
const internal = (error: FleetError) =>
  new EnvironmentHttpInternalServerError({ message: error.detail ?? "The fleet step failed." });

const makeBudget = (limit: number) =>
  Effect.map(Ref.make({ windowStart: 0, used: 0 }), (state) =>
    Effect.gen(function* () {
      const now = yield* Clock.currentTimeMillis;
      return yield* Ref.modify(state, (current) => {
        const window =
          now - current.windowStart >= WINDOW_MS ? { windowStart: now, used: 0 } : current;
        return window.used >= limit
          ? [false, window]
          : [true, { windowStart: window.windowStart, used: window.used + 1 }];
      });
    }),
  );

export const layerLive = HttpApiBuilder.group(
  EnvironmentHttpApi,
  "fleet",
  Effect.fnUntraced(function* (handlers) {
    const environment = yield* ServerEnvironment.ServerEnvironment;
    const membership = yield* FleetMembership.FleetMembership;
    const delivery = yield* FleetDelivery.FleetDelivery;
    const credentials = yield* FleetCredentials.FleetCredentials;
    const records = yield* FleetHostRecords.FleetHostRecords;
    const pinnedBudget = yield* makeBudget(FLEET_BUDGETS.pinned);
    const unpinnedBudget = yield* makeBudget(FLEET_BUDGETS.unpinned);

    /** Who is calling, from the request proof alone; sessions never authenticate here (3.1). */
    const admit = Effect.fnUntraced(function* (requirePinned: boolean) {
      const request = yield* HttpServerRequest.HttpServerRequest;
      const headers = request.headers;
      if (
        headers.origin !== undefined ||
        headers.authorization !== undefined ||
        headers.cookie !== undefined
      ) {
        return yield* forbidden("The fleet API accepts host requests only.");
      }
      const url = requestUrl(request);
      if (Option.isNone(url)) return yield* forbidden("The request address is not valid.");
      const body = yield* request.arrayBuffer.pipe(
        Effect.mapError(() => forbidden("The request body could not be read.")),
      );
      const proof = headers[FLEET_PROOF_HEADER];
      let caller: Caller = { _tag: "unpinned" };
      if (proof !== undefined) {
        const self = yield* environment.getEnvironmentId;
        const members = yield* membership.members.pipe(Effect.mapError(internal));
        const pins = new Map(
          members.map((member) => [member.environmentId, computeDpopJwkThumbprint(member.signing)]),
        );
        const verified = verifyFleetRequest({
          proof,
          self,
          pinnedSigningThumbprint: (id) => pins.get(id as EnvironmentId),
          htm: request.method,
          htu: `${url.value.origin}${url.value.pathname}`,
          body: new Uint8Array(body),
          nowSeconds: Math.floor((yield* Clock.currentTimeMillis) / 1_000),
        });
        if (verified.ok) caller = { _tag: "pinned", id: EnvironmentId.make(verified.iss) };
        else if (verified.reason !== "unpinned") {
          return yield* unauthorized("The fleet request proof is not valid.");
        }
      }
      const allowed = yield* caller._tag === "pinned" ? pinnedBudget : unpinnedBudget;
      if (!allowed) return yield* forbidden("Too many fleet requests; try again shortly.");
      if (requirePinned && caller._tag !== "pinned") {
        return yield* unauthorized("Only a pinned fleet member may call this.");
      }
      return caller;
    });

    return handlers
      .handle(
        "hostRecordRead",
        Effect.fn("environment.fleet.hostRecordRead")(function* () {
          yield* admit(true);
          return yield* records.own.pipe(Effect.mapError(internal));
        }),
      )
      .handle(
        "operationDeliver",
        Effect.fn("environment.fleet.operationDeliver")(function* (args) {
          // An owner's statement is checked on its own, whoever carries it (5.3).
          const caller = yield* admit(false);
          const answer = yield* delivery
            .deliver({
              _tag: "approval",
              approval: args.payload.approval,
              envelope: args.payload.envelope,
              from: caller._tag === "pinned" ? caller.id : undefined,
            })
            .pipe(Effect.mapError(internal));
          return {
            phase: answer.phase,
            ...(answer.reason === undefined ? {} : { reason: answer.reason }),
            ...(answer.detail === undefined ? {} : { detail: answer.detail }),
          } satisfies FleetOperationHost;
        }),
      )
      .handle(
        "credentialOffer",
        Effect.fn("environment.fleet.credentialOffer")(function* (args) {
          const caller = yield* admit(true);
          if (caller._tag !== "pinned") return yield* unauthorized("Only a pinned member offers.");
          return yield* credentials
            .receiveOffer(args.payload, caller.id)
            .pipe(Effect.mapError(internal));
        }),
      )
      .handle(
        "credentialBroker",
        Effect.fn("environment.fleet.credentialBroker")(function* () {
          yield* admit(true);
          // The custodian's token source arrives with the Codex broker (trust design 7.6).
          return yield* forbidden("This host does not broker credentials yet.");
        }),
      );
  }),
);
