import { assert, it } from "@effect/vitest";
import { ProviderInstanceId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";

import * as BurnRoutes from "./burnRoutes.ts";

const instanceId = ProviderInstanceId.make("burn-routes-test");

it.effect("the pass-through resolver leaves the session environment as it is", () =>
  Effect.gen(function* () {
    const resolver = yield* BurnRoutes.BurnRouteResolver;
    for (const routeId of [undefined, "api"]) {
      assert.deepStrictEqual(
        yield* resolver.resolveRoute({ instanceId, routeId, environment: [] }),
        {
          envOverlay: {},
          strip: [],
        },
      );
    }
  }).pipe(Effect.provide(BurnRoutes.layerPassThrough)),
);

it("an unavailable route reports only its safe detail", () => {
  const error = new BurnRoutes.BurnRouteUnavailableError({
    instanceId,
    routeId: "api",
    detail: "Set up the API route to use it.",
  });
  assert.strictEqual(error.message, "Set up the API route to use it.");
});
