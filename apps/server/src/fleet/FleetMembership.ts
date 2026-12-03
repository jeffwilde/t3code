/**
 * FleetMembership - the hosts this host acts with. It changes only when this host applies an owner
 * approval of `host.add` or `host.remove` it verified itself; never on a host's word and never from
 * a directory entry (HANDOFF 3.2, trust design 4.2-4.5). FleetDelivery is its only writer.
 *
 * @module FleetMembership
 */
import { FleetError, FleetMember, type EnvironmentId } from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";

import * as FleetStore from "./FleetStore.ts";

const Members = Schema.Array(FleetMember);
const DOCUMENT = "members";
const MAX_MEMBERS = 128;

export class FleetMembership extends Context.Service<
  FleetMembership,
  {
    /** Every member, this host included once it joined a fleet; empty before. */
    readonly members: Effect.Effect<ReadonlyArray<FleetMember>, FleetError>;
    readonly member: (
      environmentId: EnvironmentId,
    ) => Effect.Effect<Option.Option<FleetMember>, FleetError>;
    /** Adds members or updates them; a pin is kept unless the update carries a new one. */
    readonly add: (members: ReadonlyArray<FleetMember>) => Effect.Effect<void, FleetError>;
    /** The whole list at once, as a host joining a fleet takes it from the owner's approval. */
    readonly replace: (members: ReadonlyArray<FleetMember>) => Effect.Effect<void, FleetError>;
    readonly remove: (environmentId: EnvironmentId) => Effect.Effect<void, FleetError>;
    readonly changes: Stream.Stream<ReadonlyArray<FleetMember>>;
  }
>()("t3/fleet/FleetMembership") {}

const storeFailure = (cause: FleetStore.FleetStoreError) =>
  new FleetError({ reason: "failed", detail: cause.message });

const tooMany = new FleetError({ reason: "invalid", detail: "A fleet holds at most 128 hosts." });

export const make = Effect.gen(function* () {
  const store = yield* FleetStore.FleetStore;
  const lock = yield* Semaphore.make(1);
  const changes = yield* PubSub.unbounded<ReadonlyArray<FleetMember>>();

  const members = store
    .read("members", DOCUMENT, Members)
    .pipe(
      Effect.map(Option.getOrElse((): ReadonlyArray<FleetMember> => [])),
      Effect.mapError(storeFailure),
    );

  const write = Effect.fn("FleetMembership.write")(function* (next: ReadonlyArray<FleetMember>) {
    if (next.length > MAX_MEMBERS) return yield* tooMany;
    yield* store.write("members", DOCUMENT, Members, next).pipe(Effect.mapError(storeFailure));
    yield* PubSub.publish(changes, next);
  });

  const add = Effect.fn("FleetMembership.add")(function* (added: ReadonlyArray<FleetMember>) {
    yield* lock.withPermits(1)(
      Effect.gen(function* () {
        const byId = new Map((yield* members).map((member) => [member.environmentId, member]));
        for (const member of added) {
          const pinned = byId.get(member.environmentId)?.hostKeyFingerprint;
          byId.set(
            member.environmentId,
            member.hostKeyFingerprint === undefined && pinned !== undefined
              ? { ...member, hostKeyFingerprint: pinned }
              : member,
          );
        }
        yield* write([...byId.values()]);
      }),
    );
  });

  const replace = Effect.fn("FleetMembership.replace")(function* (
    next: ReadonlyArray<FleetMember>,
  ) {
    yield* lock.withPermits(1)(write(next));
  });

  const remove = Effect.fn("FleetMembership.remove")(function* (environmentId: EnvironmentId) {
    yield* lock.withPermits(1)(
      Effect.gen(function* () {
        const current = yield* members;
        yield* write(current.filter((member) => member.environmentId !== environmentId));
      }),
    );
  });

  const member = Effect.fn("FleetMembership.member")(function* (environmentId: EnvironmentId) {
    const list = yield* members;
    return Option.fromNullishOr(list.find((entry) => entry.environmentId === environmentId));
  });

  return FleetMembership.of({
    members,
    member,
    add,
    replace,
    remove,
    changes: Stream.fromPubSub(changes),
  });
});

export const layer = Layer.effect(FleetMembership, make);
