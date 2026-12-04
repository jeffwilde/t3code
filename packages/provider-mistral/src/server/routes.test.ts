import { assert, describe, it } from "@effect/vitest";

import { mistralBudgetsToWindows } from "./billing.ts";
import { mistralBurnRoutes, resolveMistralRoute, withMistralRoutes } from "./routes.ts";

const BUDGET = {
  vibe_budget: { usage_percentage: 20, initial_budget: 300, currency: "USD" },
  api_budget: { usage_percentage: 10, initial_budget: 30, currency: "USD" },
};

describe("Mistral burn routes", () => {
  it("names each allowance row's route and keeps spendPool for older clients", () => {
    const windows = mistralBudgetsToWindows(BUDGET);
    assert.deepEqual(
      windows.map((window) => [window.id, window.routeId, window.spendPool]),
      [
        ["vibe", "vibe", "vibe"],
        ["api", "api", "api"],
      ],
    );
  });

  it("offers the plan and the bundled API allowance on a Vibe connection", () => {
    const routes = mistralBurnRoutes({
      allowance: "vibe",
      vibeSignedIn: true,
      studioKey: false,
      windowIds: ["vibe", "api"],
    });
    assert.deepEqual(
      routes.map((route) => [route.id, route.kind, route.windowIds, route.setup, route.selectable]),
      [
        ["vibe", "plan", ["vibe"], { state: "ready" }, true],
        [
          "api",
          "included-api",
          ["api"],
          { state: "needs-setup", methodId: "studio-api-key" },
          false,
        ],
      ],
    );
    assert.isTrue(routes.every((route) => route.credentialScope === "fleet-replicable"));
    const ready = mistralBurnRoutes({
      allowance: "vibe",
      vibeSignedIn: false,
      studioKey: true,
      windowIds: [],
    });
    assert.deepEqual(ready[0]?.setup, {
      state: "needs-setup",
      methodId: "browser-auth-delegated",
    });
    assert.deepEqual(ready[1]?.setup, { state: "ready" });
    // Ready routes are selectable: the spawn applies the agent's default route.
    assert.isTrue(ready[1]?.selectable);
  });

  it("leaves the choice to the harness on an API connection", () => {
    const routes = mistralBurnRoutes({
      allowance: "api",
      vibeSignedIn: false,
      studioKey: true,
      windowIds: ["api"],
    });
    assert.deepEqual(
      routes.map((route) => [route.id, route.kind, route.selectable]),
      [["api", "via-harness", false]],
    );
  });

  it("attaches routes to usage limits, available or not", () => {
    const limits = withMistralRoutes(
      { checkedAt: "2026-12-03T00:00:00.000Z", windows: [] },
      { allowance: "vibe", vibeSignedIn: true, studioKey: false },
    );
    assert.deepEqual(
      limits?.routes?.map((route) => route.id),
      ["vibe", "api"],
    );
    assert.isUndefined(
      withMistralRoutes(undefined, { allowance: "vibe", vibeSignedIn: true, studioKey: false }),
    );
  });

  it("takes the thread's route, then the instance default, then the allowance's", () => {
    assert.equal(resolveMistralRoute("api", "vibe", "vibe"), "api");
    assert.equal(resolveMistralRoute(undefined, "api", "vibe"), "api");
    assert.equal(resolveMistralRoute(undefined, undefined, "vibe"), "vibe");
    assert.equal(resolveMistralRoute(undefined, undefined, "api"), "api");
  });
});
