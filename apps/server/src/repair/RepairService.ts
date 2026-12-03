import {
  ComposerContextId,
  FleetError,
  type FleetRepairPrepareInput,
  type FleetRepairPrepareResult,
} from "@t3tools/contracts";
import { FAKE_FLEET_ALPHA } from "@t3tools/shared/fleetFixtures";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

/**
 * Turns a repair descriptor into a repair thread's packet: the prompt, the installation skills
 * that handle its kind, and the output schema the agent submits against. The client launches the
 * thread with `orchestration.launchThread`.
 */
export class RepairService extends Context.Service<
  RepairService,
  {
    readonly prepare: (
      input: FleetRepairPrepareInput,
      sessionId: string,
    ) => Effect.Effect<FleetRepairPrepareResult, FleetError>;
  }
>()("t3/repair/RepairService") {}

/** Until the repair service lands, a host answers that it cannot prepare repairs. */
export const layer = Layer.succeed(
  RepairService,
  RepairService.of({
    prepare: Effect.fn("RepairService.prepare")(function* () {
      return yield* new FleetError({
        reason: "unavailable",
        detail: "This host cannot prepare repairs yet.",
      });
    }),
  }),
);

/** A fixed packet for the scripted fleet (`T3CODE_FLEET_FAKES=1`). */
export const layerFake = Layer.succeed(
  RepairService,
  RepairService.of({
    prepare: Effect.fn("RepairService.fake.prepare")((input: FleetRepairPrepareInput) =>
      Effect.succeed({
        prompt: `Read the attached repair packet and fix the ${input.descriptor.kind} problem it describes.`,
        context: {
          version: 1,
          records: [
            {
              version: 1,
              kind: "skill",
              contextId: ComposerContextId.make("fake-repair-skill"),
              label: "example-provider-upgrade",
              name: "example-provider-upgrade",
            },
          ],
        },
        suggestedModelSelection: null,
        projectRef: { kind: "scratch", environmentId: FAKE_FLEET_ALPHA },
        outputSchema: {
          type: "object",
          properties: { outcome: { type: "string", enum: ["fixed", "proposed", "diagnosed"] } },
          required: ["outcome"],
        },
      } satisfies FleetRepairPrepareResult),
    ),
  }),
);
