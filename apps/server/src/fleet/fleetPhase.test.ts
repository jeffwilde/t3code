import { assert, it } from "@effect/vitest";

import { aggregateOperationPhase } from "./fleetPhase.ts";

it("adds host phases up to the operation phase", () => {
  const cases = [
    [["succeeded", "succeeded"], "succeeded"],
    [["succeeded", "skipped"], "succeeded"],
    [["succeeded", "failed"], "partial"],
    [["failed", "skipped"], "failed"],
    [["failed", "failed"], "failed"],
    [["succeeded", "pending"], "running"],
    [["failed", "needs-user"], "running"],
    [["running"], "running"],
    [[], "succeeded"],
  ] as const;
  for (const [phases, expected] of cases) {
    assert.strictEqual(aggregateOperationPhase(phases, false), expected, phases.join(","));
  }
  assert.strictEqual(aggregateOperationPhase(["succeeded", "pending"], true), "cancelled");
});
