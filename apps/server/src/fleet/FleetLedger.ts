/**
 * FleetLedger - what this host already did with fleet changes: each operation id applied at most
 * once, and for each object a change touches, the newest (iat, id) applied, so a late or reordered
 * approval never undoes a newer one (trust design 5.3, steps 6-7).
 *
 * @module FleetLedger
 */
import { FleetError, FleetOperationHostReason, FleetOperationHostPhase } from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

import * as FleetStore from "./FleetStore.ts";

/** A host's answer to one delivery. */
export const FleetStepResult = Schema.Struct({
  phase: FleetOperationHostPhase,
  reason: Schema.optionalKey(FleetOperationHostReason),
  detail: Schema.optionalKey(Schema.String),
});
export type FleetStepResult = typeof FleetStepResult.Type;

/** An approval's place in the newer-wins order. */
export interface ChangeStamp {
  readonly iat: number;
  readonly id: string;
}

const ChangeStampSchema = Schema.Struct({ iat: Schema.Int, id: Schema.String });

export function isNewer(left: ChangeStamp, right: ChangeStamp): boolean {
  return left.iat !== right.iat ? left.iat > right.iat : left.id > right.id;
}

const storeFailure = (cause: FleetStore.FleetStoreError) =>
  new FleetError({ reason: "failed", detail: cause.message });

export class FleetLedger extends Context.Service<
  FleetLedger,
  {
    readonly applied: (id: string) => Effect.Effect<Option.Option<FleetStepResult>, FleetError>;
    readonly recordApplied: (
      id: string,
      result: FleetStepResult,
    ) => Effect.Effect<void, FleetError>;
    /** The keys among `keys` that `stamp` may still change: none newer was applied to them. */
    readonly current: (
      keys: ReadonlyArray<string>,
      stamp: ChangeStamp,
    ) => Effect.Effect<ReadonlyArray<string>, FleetError>;
    readonly recordObjects: (
      keys: ReadonlyArray<string>,
      stamp: ChangeStamp,
    ) => Effect.Effect<void, FleetError>;
    /** Runs `use` with no other ledger section in between. */
    readonly exclusive: <A, E, R>(use: Effect.Effect<A, E, R>) => Effect.Effect<A, E, R>;
  }
>()("t3/fleet/FleetLedger") {}

export const make = Effect.gen(function* () {
  const store = yield* FleetStore.FleetStore;
  const lock = yield* Semaphore.make(1);

  const applied = Effect.fn("FleetLedger.applied")(function* (id: string) {
    return yield* store.read("applied", id, FleetStepResult).pipe(Effect.mapError(storeFailure));
  });

  const recordApplied = Effect.fn("FleetLedger.recordApplied")(function* (
    id: string,
    result: FleetStepResult,
  ) {
    yield* store.write("applied", id, FleetStepResult, result).pipe(Effect.mapError(storeFailure));
  });

  const current = Effect.fn("FleetLedger.current")(function* (
    keys: ReadonlyArray<string>,
    stamp: ChangeStamp,
  ) {
    const stamps = yield* Effect.forEach(keys, (key) =>
      store.read("objects", key, ChangeStampSchema).pipe(Effect.mapError(storeFailure)),
    );
    return keys.filter((_, index) => {
      const previous = stamps[index];
      return previous === undefined || Option.isNone(previous) || isNewer(stamp, previous.value);
    });
  });

  const recordObjects = Effect.fn("FleetLedger.recordObjects")(function* (
    keys: ReadonlyArray<string>,
    stamp: ChangeStamp,
  ) {
    yield* Effect.forEach(
      keys,
      (key) =>
        store
          .write("objects", key, ChangeStampSchema, { iat: stamp.iat, id: stamp.id })
          .pipe(Effect.mapError(storeFailure)),
      { discard: true },
    );
  });

  return FleetLedger.of({
    applied,
    recordApplied,
    current,
    recordObjects,
    exclusive: lock.withPermits(1),
  });
});

export const layer = Layer.effect(FleetLedger, make);
