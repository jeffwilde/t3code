import { assert, it } from "@effect/vitest";
import { ProviderInstanceId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";

import * as BurnRoutes from "./burnRoutes.ts";
import { layer, routeCredentialVariable } from "./burnRoutesResolver.ts";

const instanceId = ProviderInstanceId.make("codex");
const variable = (name: string, value: string) => ({ name, value, sensitive: true });
const environment = [
  variable(routeCredentialVariable("included-api", "OPENAI_API_KEY"), "sk-included"),
  variable("CODEX_HOME", "/home/codex"),
];

it.effect("hands the included API key only to that route's sessions", () =>
  Effect.gen(function* () {
    const resolver = yield* BurnRoutes.BurnRouteResolver;
    assert.deepStrictEqual(
      yield* resolver.resolveRoute({ instanceId, routeId: "included-api", environment }),
      {
        envOverlay: { OPENAI_API_KEY: "sk-included" },
        strip: ["T3CODE_ROUTE_INCLUDED_API__OPENAI_API_KEY"],
      },
    );
    for (const routeId of [undefined, "plan"]) {
      assert.deepStrictEqual(yield* resolver.resolveRoute({ instanceId, routeId, environment }), {
        envOverlay: {},
        strip: ["T3CODE_ROUTE_INCLUDED_API__OPENAI_API_KEY", "OPENAI_API_KEY"],
      });
    }
  }).pipe(Effect.provide(layer)),
);

it.effect("refuses a route that has no key on this host instead of spending the plan", () =>
  Effect.gen(function* () {
    const resolver = yield* BurnRoutes.BurnRouteResolver;
    const error = yield* Effect.flip(
      resolver.resolveRoute({ instanceId, routeId: "included-api", environment: [] }),
    );
    assert.strictEqual(error._tag, "BurnRouteUnavailableError");
    assert.deepStrictEqual(
      yield* resolver.resolveRoute({ instanceId, routeId: "vibe", environment: [] }),
      { envOverlay: {}, strip: [] },
    );
  }).pipe(Effect.provide(layer)),
);
