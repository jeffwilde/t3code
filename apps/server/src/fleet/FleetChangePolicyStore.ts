/**
 * FleetChangePolicyStore - the change policy this host applies (HANDOFF 3.10): the owner's last
 * approved change, else the installation's declaration. It changes only through an owner approval,
 * never as a member's automatic proposal, so changing it always asks first.
 *
 * @module FleetChangePolicyStore
 */
import { ChangePolicy, FleetError } from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import * as InstallationService from "../installation/InstallationService.ts";
import { effectiveChangePolicy } from "./fleetChangePolicy.ts";
import * as FleetStore from "./FleetStore.ts";

const storeFailure = (cause: FleetStore.FleetStoreError) =>
  new FleetError({ reason: "failed", detail: cause.message });

export class FleetChangePolicyStore extends Context.Service<
  FleetChangePolicyStore,
  {
    readonly effective: Effect.Effect<ChangePolicy, FleetError>;
    /** Only after this host verified the owner's approval of the change. */
    readonly set: (policy: ChangePolicy) => Effect.Effect<void, FleetError>;
  }
>()("t3/fleet/FleetChangePolicyStore") {}

export const make = Effect.gen(function* () {
  const store = yield* FleetStore.FleetStore;
  const installation = yield* InstallationService.InstallationService;

  const effective = Effect.gen(function* () {
    const override = yield* store
      .read("policy", "change-policy", ChangePolicy)
      .pipe(Effect.mapError(storeFailure));
    const declared = yield* installation.read.pipe(
      Effect.map((snapshot) => snapshot.changePolicy),
      Effect.option,
    );
    return effectiveChangePolicy({
      override: Option.getOrUndefined(override),
      declared: Option.getOrUndefined(declared),
    });
  }).pipe(Effect.withSpan("FleetChangePolicyStore.effective"));

  const set = Effect.fn("FleetChangePolicyStore.set")(function* (policy: ChangePolicy) {
    yield* store
      .write("policy", "change-policy", ChangePolicy, policy)
      .pipe(Effect.mapError(storeFailure));
  });

  return FleetChangePolicyStore.of({ effective, set });
});

export const layer = Layer.effect(FleetChangePolicyStore, make);
