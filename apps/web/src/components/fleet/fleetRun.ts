import { useAtomValue } from "@effect/atom-react";
import { FleetError } from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { AsyncResult, Atom } from "effect/reactivity";

const isFleetError = Schema.is(FleetError);

const safeDetail = (error: Option.Option<unknown>) => {
  const value = Option.getOrUndefined(error);
  return isFleetError(value) ? value.detail : null;
};

export type FleetRunResult<A> =
  | { readonly ok: true; readonly value: A }
  | { readonly ok: false; readonly message: string | null };

/** A fleet error's detail is safe to show; anything else is reported without its text. */
export async function runFleet<A>(
  effect: Effect.Effect<A, FleetError>,
): Promise<FleetRunResult<A>> {
  const exit = await Effect.runPromiseExit(effect);
  if (Exit.isSuccess(exit)) return { ok: true, value: exit.value };
  return { ok: false, message: safeDetail(Cause.findErrorOption(exit.cause)) };
}

/** The latest value of a fleet subscription atom, and its error when it failed. */
export function useFleetAtom<A>(atom: Atom.Atom<AsyncResult.AsyncResult<A, unknown>>) {
  const result = useAtomValue(atom);
  return {
    value: AsyncResult.getOrElse(result, () => null),
    error: result._tag === "Failure" ? safeDetail(Cause.findErrorOption(result.cause)) : null,
  };
}
