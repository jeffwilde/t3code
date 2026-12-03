import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as TestClock from "effect/testing/TestClock";
import { afterAll, vi } from "vite-plus/test";

// The fleet flag is a build define read once at module load, so it is set before any import.
vi.hoisted(() => vi.stubGlobal("__T3CODE_FLEET_PRIVATE__", true));
afterAll(() => vi.unstubAllGlobals());

import * as DesktopUpdates from "./DesktopUpdates.ts";
import { READ_ONLY_INSTALL_REASON } from "./readOnlyInstall.ts";
import { makeHarness } from "./updatesTestHarness.ts";

const configured = (installWritable: boolean) => {
  const harness = makeHarness({ installWritable });
  return Effect.scoped(
    Effect.gen(function* () {
      const updates = yield* DesktopUpdates.DesktopUpdates;
      yield* updates.configure;
      return { reason: yield* updates.disabledReason, checks: harness.checkCount() };
    }),
  ).pipe(Effect.provide(Layer.merge(TestClock.layer(), harness.layer)));
};

describe("fleet desktop updates", () => {
  it.effect("leave a copy the user cannot write to its installation", () =>
    Effect.gen(function* () {
      const readOnly = yield* configured(false);
      assert.deepEqual(readOnly.reason, Option.some(READ_ONLY_INSTALL_REASON));
      assert.equal(readOnly.checks, 0);
      const writable = yield* configured(true);
      assert.notDeepEqual(writable.reason, Option.some(READ_ONLY_INSTALL_REASON));
    }),
  );
});
