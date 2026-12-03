import {
  AuthSessionId,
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
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";

import * as ProcessRunner from "../processRunner.ts";
import * as FleetApprovalKeys from "./FleetApprovalKeys.ts";
import * as FleetApprovals from "./FleetApprovals.ts";
import * as FleetChangePolicyStore from "./FleetChangePolicyStore.ts";
import * as FleetCredentials from "./FleetCredentials.ts";
import * as FleetDelivery from "./FleetDelivery.ts";
import * as FleetDirectory from "./FleetDirectory.ts";
import * as FleetHostKeys from "./FleetHostKeys.ts";
import * as FleetHostRecords from "./FleetHostRecords.ts";
import * as FleetLedger from "./FleetLedger.ts";
import * as FleetMembership from "./FleetMembership.ts";
import * as FleetOperations from "./FleetOperations.ts";
import * as FleetStore from "./FleetStore.ts";
import * as FleetHttp from "./http.ts";
import * as ProviderCredentials from "./providerCredentials.ts";
import * as FleetTransport from "./FleetTransport.ts";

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

/** The fleet core over one transport: in-process for tests, the fleet API once links exist. */
export const makeLayerCore = <E, R, E2, R2>(
  transport: Layer.Layer<FleetTransport.FleetTransport, E, R>,
  hostKeys: Layer.Layer<FleetHostKeys.FleetHostKeys, E2, R2>,
) =>
  FleetOperations.layer.pipe(
    Layer.provideMerge(FleetHostRecords.layer),
    Layer.provideMerge(FleetDelivery.layer),
    Layer.provideMerge(FleetCredentials.layer),
    Layer.provideMerge(FleetApprovals.layer),
    // The transport reaches members at the addresses and keys membership pinned.
    Layer.provideMerge(transport),
    Layer.provideMerge(
      Layer.mergeAll(
        FleetApprovalKeys.layer,
        FleetLedger.layer,
        FleetMembership.layer,
        FleetChangePolicyStore.layer,
      ),
    ),
    Layer.provideMerge(FleetApprovalKeys.layerSessions),
    Layer.provideMerge(FleetStore.layer),
    Layer.provideMerge(hostKeys),
  );

const makeLive = Effect.gen(function* () {
  const operations = yield* FleetOperations.FleetOperations;
  const records = yield* FleetHostRecords.FleetHostRecords;
  const membership = yield* FleetMembership.FleetMembership;
  const keys = yield* FleetApprovalKeys.FleetApprovalKeys;
  const directory = yield* Effect.serviceOption(FleetDirectory.FleetDirectory);
  // Codex instances, built below the fleet core, reach its credentials through the relay.
  const relay = yield* Effect.serviceOption(ProviderCredentials.FleetCredentialsRelay);
  if (Option.isSome(relay)) {
    yield* Ref.set(relay.value, Option.some(yield* FleetCredentials.FleetCredentials));
  }
  // Operations a restart interrupted are delivered again; recipients apply each id once.
  yield* operations.resume.pipe(Effect.ignore({ log: true }), Effect.forkScoped);
  return FleetService.of({
    members: Effect.gen(function* () {
      const members = yield* membership.members;
      const pinned = new Set(members.map((member) => member.environmentId));
      const candidates = Option.isSome(directory)
        ? (yield* directory.value.candidates).filter((host) => !pinned.has(host.environmentId))
        : [];
      return {
        members: members.map(FleetMembership.publicMember),
        ...(candidates.length === 0 ? {} : { candidates }),
      };
    }),
    hostRecord: Effect.fn("FleetService.hostRecord")(function* (input: FleetHostRecordInput) {
      return yield* records.read(input.environmentId);
    }),
    startOperation: Effect.fn("FleetService.startOperation")(function* (
      input: FleetOperationStartInput,
    ) {
      return yield* operations.start(input);
    }),
    subscribeOperation: (input: FleetOperationInput) => operations.subscribe(input.operationId),
    respondOperation: Effect.fn("FleetService.respondOperation")(function* (
      input: FleetOperationRespondInput,
    ) {
      return yield* operations.respond(input);
    }),
    cancelOperation: Effect.fn("FleetService.cancelOperation")(function* (
      input: FleetOperationInput,
    ) {
      return yield* operations.cancel(input.operationId);
    }),
    registerApprovalKey: Effect.fn("FleetService.registerApprovalKey")(function* (
      input: FleetApprovalKeyRegisterInput,
      sessionId: string,
    ) {
      return yield* keys.register(input, AuthSessionId.make(sessionId));
    }),
  });
});

/**
 * The fleet service and its API over fleet links: members reach each other at the origins and
 * keys this host pinned. With no members yet, every operation applies on this host alone.
 */
export const layer = Layer.merge(Layer.effect(FleetService, makeLive), FleetHttp.layerPeerApi).pipe(
  Layer.provide(FleetDirectory.layer.pipe(Layer.provide(ProcessRunner.layer))),
  Layer.provide(makeLayerCore(FleetTransport.layerHttp, FleetHostKeys.layer)),
);

/** The service over a core built elsewhere, as fleet test hosts build theirs. */
export const layerOverCore = Layer.effect(FleetService, makeLive);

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
