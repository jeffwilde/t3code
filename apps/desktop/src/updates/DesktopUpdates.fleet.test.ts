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
import { flushCallbacks, makeHarness } from "./updatesTestHarness.ts";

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

  it.effect("offer the update behavior only where the app can replace itself", () =>
    Effect.gen(function* () {
      const stateOf = (installWritable: boolean) => {
        const harness = makeHarness({ installWritable });
        return Effect.scoped(
          Effect.gen(function* () {
            const updates = yield* DesktopUpdates.DesktopUpdates;
            yield* updates.configure;
            return yield* updates.getState;
          }),
        ).pipe(Effect.provide(Layer.merge(TestClock.layer(), harness.layer)));
      };
      assert.equal((yield* stateOf(true)).clientUpdateBehavior, "automatic");
      assert.isFalse("clientUpdateBehavior" in (yield* stateOf(false)));
    }),
  );

  it.effect("hold an install that would break a session server this upgrade leaves running", () => {
    const harness = makeHarness({ installWritable: true });
    return Effect.scoped(
      Effect.gen(function* () {
        const updates = yield* DesktopUpdates.DesktopUpdates;
        yield* updates.configure;
        harness.emit("update-available", {
          version: "1.2.4",
          backend: { minServerVersion: "1.2.0" },
        });
        yield* flushCallbacks;
        harness.emit("update-downloaded", {
          version: "1.2.4",
          backend: { minServerVersion: "1.2.0" },
        });
        yield* flushCallbacks;

        yield* updates.reportRunningBackends([
          { serverVersion: "1.1.0", orchestrationProtocol: null, replacedWithApp: false },
        ]);
        const held = yield* updates.install;
        assert.isFalse(held.accepted);
        assert.equal(harness.quitAndInstalls(), 0);
        assert.include(held.state.message ?? "", "1.1.0");

        // The app's own local server is replaced with it, so it never blocks the install.
        yield* updates.reportRunningBackends([
          { serverVersion: "1.1.0", orchestrationProtocol: null, replacedWithApp: true },
        ]);
        assert.isTrue((yield* updates.install).accepted);
        assert.equal(harness.quitAndInstalls(), 1);
      }),
    ).pipe(Effect.provide(Layer.merge(TestClock.layer(), harness.layer)));
  });

  it.effect("let a click install under manual behavior when no constraint is declared", () => {
    const harness = makeHarness({ installWritable: true });
    return Effect.scoped(
      Effect.gen(function* () {
        const updates = yield* DesktopUpdates.DesktopUpdates;
        yield* updates.configure;
        yield* updates.noteClientUpdateBehavior("manual");
        harness.emit("update-available", { version: "1.2.4" });
        yield* flushCallbacks;
        harness.emit("update-downloaded", { version: "1.2.4" });
        yield* flushCallbacks;
        assert.equal((yield* updates.getState).clientUpdateBehavior, "manual");
        assert.isTrue((yield* updates.install).accepted);
      }),
    ).pipe(Effect.provide(Layer.merge(TestClock.layer(), harness.layer)));
  });
});
