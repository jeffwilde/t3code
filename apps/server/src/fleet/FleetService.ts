import {
  FleetError,
  type FleetApprovalKeyRegisterInput,
  type FleetApprovalKeyRegisterResult,
  type FleetHostRecord,
  type FleetHostRecordInput,
  type FleetMembersResult,
  type FleetOperation,
  type FleetOperationInput,
  type FleetOperationRespondInput,
  type FleetOperationStartInput,
} from "@t3tools/contracts";
import {
  FAKE_FLEET_ALPHA,
  FAKE_FLEET_HOST_RECORDS,
  FAKE_FLEET_MEMBERS,
  FAKE_FLEET_OPERATIONS,
  cancelFakeFleetOperation,
  respondFakeFleetOperation,
  startFakeFleetOperation,
} from "@t3tools/shared/fleetFixtures";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";

/**
 * The fleet this host belongs to: members, host records and durable fleet operations. A client
 * may send a fleet command to any reachable host, which coordinates it over fleet links.
 */
export class FleetService extends Context.Service<
  FleetService,
  {
    readonly members: Effect.Effect<FleetMembersResult, FleetError>;
    readonly hostRecord: (
      input: FleetHostRecordInput,
    ) => Effect.Effect<FleetHostRecord, FleetError>;
    /** `sessionId` is the client session that receives the operation's interactions. */
    readonly startOperation: (
      input: FleetOperationStartInput,
      sessionId: string,
    ) => Effect.Effect<FleetOperation, FleetError>;
    readonly subscribeOperation: (
      input: FleetOperationInput,
      sessionId: string,
    ) => Stream.Stream<FleetOperation, FleetError>;
    readonly respondOperation: (
      input: FleetOperationRespondInput,
      sessionId: string,
    ) => Effect.Effect<FleetOperation, FleetError>;
    readonly cancelOperation: (
      input: FleetOperationInput,
      sessionId: string,
    ) => Effect.Effect<FleetOperation, FleetError>;
    /** Binds an owner device's approval key to `sessionId`'s owner. */
    readonly registerApprovalKey: (
      input: FleetApprovalKeyRegisterInput,
      sessionId: string,
    ) => Effect.Effect<FleetApprovalKeyRegisterResult, FleetError>;
  }
>()("t3/fleet/FleetService") {}

const noFleet = new FleetError({ reason: "unavailable", detail: "This host is not in a fleet." });

/** Until the fleet core lands, a host answers every fleet call with "not in a fleet". */
export const layer = Layer.succeed(
  FleetService,
  FleetService.of({
    members: Effect.fail(noFleet),
    hostRecord: Effect.fn("FleetService.hostRecord")(function* () {
      return yield* noFleet;
    }),
    startOperation: Effect.fn("FleetService.startOperation")(function* () {
      return yield* noFleet;
    }),
    subscribeOperation: () => Stream.fail(noFleet),
    respondOperation: Effect.fn("FleetService.respondOperation")(function* () {
      return yield* noFleet;
    }),
    cancelOperation: Effect.fn("FleetService.cancelOperation")(function* () {
      return yield* noFleet;
    }),
    registerApprovalKey: Effect.fn("FleetService.registerApprovalKey")(function* () {
      return yield* noFleet;
    }),
  }),
);

const notFound = (detail: string) => new FleetError({ reason: "not-found", detail });

/** The scripted three-host fleet, selected by `T3CODE_FLEET_FAKES=1`. */
export const layerFake = Layer.effect(
  FleetService,
  Effect.gen(function* () {
    const operations = yield* Ref.make(
      new Map<string, SubscriptionRef.SubscriptionRef<FleetOperation>>(),
    );
    for (const operation of FAKE_FLEET_OPERATIONS) {
      const ref = yield* SubscriptionRef.make(operation);
      yield* Ref.update(operations, (current) => new Map(current).set(operation.id, ref));
    }
    const started = yield* Ref.make(0);
    const find = Effect.fn("FleetService.fake.find")(function* (operationId: string) {
      const ref = (yield* Ref.get(operations)).get(operationId);
      if (ref === undefined) return yield* notFound("There is no fleet operation with this id.");
      return ref;
    });

    return FleetService.of({
      members: Effect.succeed({ members: FAKE_FLEET_MEMBERS }),
      hostRecord: Effect.fn("FleetService.fake.hostRecord")(function* (
        input: FleetHostRecordInput,
      ) {
        const environmentId = input.environmentId ?? FAKE_FLEET_ALPHA;
        const record = FAKE_FLEET_HOST_RECORDS.find(
          (candidate) => candidate.environmentId === environmentId,
        );
        if (record === undefined) return yield* notFound("That host is not a fleet member.");
        return record;
      }),
      startOperation: Effect.fn("FleetService.fake.startOperation")(function* (
        input: FleetOperationStartInput,
      ) {
        const count = yield* Ref.updateAndGet(started, (value) => value + 1);
        const operation = startFakeFleetOperation(
          `fake-op-${count}`,
          input,
          DateTime.formatIso(yield* DateTime.now),
        );
        const ref = yield* SubscriptionRef.make(operation);
        yield* Ref.update(operations, (current) => new Map(current).set(operation.id, ref));
        return operation;
      }),
      subscribeOperation: (input: FleetOperationInput) =>
        Stream.unwrap(Effect.map(find(input.operationId), SubscriptionRef.changes)),
      respondOperation: Effect.fn("FleetService.fake.respondOperation")(function* (
        input: FleetOperationRespondInput,
      ) {
        const ref = yield* find(input.operationId);
        const next = respondFakeFleetOperation(yield* SubscriptionRef.get(ref), input);
        if (next === undefined) {
          return yield* new FleetError({
            reason: "invalid",
            detail: "That host is not waiting for this answer.",
          });
        }
        yield* SubscriptionRef.set(ref, next);
        return next;
      }),
      cancelOperation: Effect.fn("FleetService.fake.cancelOperation")(function* (
        input: FleetOperationInput,
      ) {
        const ref = yield* find(input.operationId);
        return yield* SubscriptionRef.updateAndGet(ref, cancelFakeFleetOperation);
      }),
      registerApprovalKey: Effect.fn("FleetService.fake.registerApprovalKey")(() =>
        Effect.succeed({ keyId: "fake-key-1" }),
      ),
    });
  }),
);
