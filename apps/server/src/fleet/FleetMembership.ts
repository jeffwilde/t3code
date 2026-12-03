/**
 * FleetMembership - the hosts this host acts with and the keys and address it pinned for each. It
 * changes only when this host applies an owner approval of `host.add` or `host.remove` it verified
 * itself; never on a host's word and never from a directory entry (trust design 4.2-4.5).
 */
import {
  EnvironmentId,
  FleetError,
  OwnerProofSummary,
  TrimmedNonEmptyString,
  type FleetMember,
} from "@t3tools/contracts";
import { computeDpopJwkThumbprint, DpopPublicJwk } from "@t3tools/shared/dpop";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";

import * as FleetStore from "./FleetStore.ts";

/** A host as the owner's client read it from that host: what members pin (trust design 4.2). */
export const FleetHostIdentity = Schema.Struct({
  environmentId: EnvironmentId,
  name: TrimmedNonEmptyString,
  origin: TrimmedNonEmptyString,
  signing: DpopPublicJwk,
  sealing: DpopPublicJwk,
});
export type FleetHostIdentity = typeof FleetHostIdentity.Type;

export const PinnedMember = Schema.Struct({
  ...FleetHostIdentity.fields,
  addedAt: Schema.optionalKey(Schema.String),
  addedBy: Schema.optionalKey(OwnerProofSummary),
});
export type PinnedMember = typeof PinnedMember.Type;

const PinnedMembers = Schema.Array(PinnedMember);
const DOCUMENT = "members";
const MAX_MEMBERS = 128;

/** A member as clients see it: its signing key's thumbprint, never the keys themselves. */
export function publicMember(member: PinnedMember): FleetMember {
  return {
    environmentId: member.environmentId,
    name: member.name,
    origin: member.origin,
    hostKeyFingerprint: computeDpopJwkThumbprint(member.signing),
    ...(member.addedAt === undefined ? {} : { addedAt: member.addedAt }),
    ...(member.addedBy === undefined ? {} : { addedBy: member.addedBy }),
  };
}

export class FleetMembership extends Context.Service<
  FleetMembership,
  {
    /** Every pinned member, this host included once it joined a fleet; empty before. */
    readonly members: Effect.Effect<ReadonlyArray<PinnedMember>, FleetError>;
    readonly member: (
      environmentId: EnvironmentId,
    ) => Effect.Effect<Option.Option<PinnedMember>, FleetError>;
    /** Pins added members or re-pins them; nothing else changes. */
    readonly add: (members: ReadonlyArray<PinnedMember>) => Effect.Effect<void, FleetError>;
    /** The whole list at once, as a host joining a fleet takes it from the owner's approval. */
    readonly replace: (members: ReadonlyArray<PinnedMember>) => Effect.Effect<void, FleetError>;
    readonly remove: (environmentId: EnvironmentId) => Effect.Effect<void, FleetError>;
    readonly changes: Stream.Stream<ReadonlyArray<PinnedMember>>;
  }
>()("t3/fleet/FleetMembership") {}

const storeFailure = (cause: FleetStore.FleetStoreError) =>
  new FleetError({ reason: "failed", detail: cause.message });

const tooMany = new FleetError({ reason: "invalid", detail: "A fleet holds at most 128 hosts." });

export const make = Effect.gen(function* () {
  const store = yield* FleetStore.FleetStore;
  const lock = yield* Semaphore.make(1);
  const changes = yield* PubSub.unbounded<ReadonlyArray<PinnedMember>>();

  const members = store
    .read("members", DOCUMENT, PinnedMembers)
    .pipe(
      Effect.map(Option.getOrElse((): ReadonlyArray<PinnedMember> => [])),
      Effect.mapError(storeFailure),
    );

  const write = Effect.fn("FleetMembership.write")(function* (next: ReadonlyArray<PinnedMember>) {
    if (next.length > MAX_MEMBERS) return yield* tooMany;
    yield* store
      .write("members", DOCUMENT, PinnedMembers, next)
      .pipe(Effect.mapError(storeFailure));
    yield* PubSub.publish(changes, next);
  });

  const add = Effect.fn("FleetMembership.add")(function* (added: ReadonlyArray<PinnedMember>) {
    yield* lock.withPermits(1)(
      Effect.gen(function* () {
        const byId = new Map((yield* members).map((entry) => [entry.environmentId, entry]));
        for (const entry of added) byId.set(entry.environmentId, entry);
        yield* write([...byId.values()]);
      }),
    );
  });

  const replace = Effect.fn("FleetMembership.replace")(function* (
    next: ReadonlyArray<PinnedMember>,
  ) {
    yield* lock.withPermits(1)(write(next));
  });

  const remove = Effect.fn("FleetMembership.remove")(function* (environmentId: EnvironmentId) {
    yield* lock.withPermits(1)(
      Effect.gen(function* () {
        const current = yield* members;
        yield* write(current.filter((entry) => entry.environmentId !== environmentId));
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
