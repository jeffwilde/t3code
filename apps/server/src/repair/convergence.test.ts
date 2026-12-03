import { assert, it } from "@effect/vitest";
import {
  ProviderDriverKind,
  ProviderInstanceId,
  type RepairDescriptor,
  type ServerProvider,
} from "@t3tools/contracts";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Ref from "effect/Ref";
import * as TestClock from "effect/testing/TestClock";

import { presentProviderForFleet } from "./describeRepair.ts";
import { awaitRepairConvergence, isRepairConverged } from "./convergence.ts";

const driver = ProviderDriverKind.make("claudeAgent");
const instanceId = ProviderInstanceId.make("claude-work");

const provider = (version: string): ServerProvider =>
  presentProviderForFleet({
    driver,
    instanceId,
    enabled: true,
    installed: true,
    version,
    status: "ready",
    checkedAt: "2026-12-03T00:00:00.000Z",
    auth: { status: "authenticated" },
    models: [],
    skills: [],
    slashCommands: [],
    versionAdvisory: {
      status: version === "1.0.100" ? "current" : "behind_latest",
      currentVersion: version,
      latestVersion: "1.0.100",
      updateCommand: null,
      canUpdate: false,
      checkedAt: "2026-12-03T00:00:00.000Z",
      message: null,
    },
  });

const descriptor = provider("1.0.92").versionAdvisory!.repair!;

it("reads a behind advisory as not converged and a current one as converged", () => {
  assert.isFalse(isRepairConverged(descriptor, [provider("1.0.92")]));
  assert.isTrue(isRepairConverged(descriptor, [provider("1.0.100")]));
  const other: RepairDescriptor = {
    ...descriptor,
    subject: { instanceId: ProviderInstanceId.make("x") },
  };
  assert.isTrue(isRepairConverged(other, [provider("1.0.92")]));
});

it.effect("a fake output clears the advisory after refresh", () =>
  Effect.gen(function* () {
    const installed = yield* Ref.make("1.0.92");
    const refreshes = yield* Ref.make(0);
    const refresh = Ref.update(refreshes, (count) => count + 1).pipe(
      Effect.andThen(Ref.get(installed)),
      Effect.map((version) => [provider(version)]),
    );
    const watching = yield* awaitRepairConvergence({
      descriptor,
      refresh,
      every: Duration.seconds(30),
      timeout: Duration.minutes(10),
    }).pipe(Effect.forkChild);
    yield* TestClock.adjust(Duration.seconds(60));
    assert.isUndefined(watching.pollUnsafe());
    // The agent's output was applied: the host now runs the latest version.
    yield* Ref.set(installed, "1.0.100");
    yield* TestClock.adjust(Duration.seconds(30));
    assert.strictEqual(yield* Fiber.join(watching), "converged");
    assert.isAtLeast(yield* Ref.get(refreshes), 3);
  }),
);

it.effect("gives up after the timeout", () =>
  Effect.gen(function* () {
    const watching = yield* awaitRepairConvergence({
      descriptor,
      refresh: Effect.succeed([provider("1.0.92")]),
      timeout: Duration.minutes(5),
    }).pipe(Effect.forkChild);
    yield* TestClock.adjust(Duration.minutes(5));
    assert.strictEqual(yield* Fiber.join(watching), "timed-out");
  }),
);
