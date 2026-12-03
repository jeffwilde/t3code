import { assert, it } from "@effect/vitest";
import { ProviderInstanceId, ProviderSessionId, ThreadId } from "@t3tools/contracts";
import * as BurnRoutes from "@t3tools/provider-core/server/burnRoutes";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as CodexAdapterV2 from "../orchestration-v2/Adapters/CodexAdapterV2.ts";
import {
  CODEX_ROUTE_PROVIDER_ID,
  codexRouteThreadParams,
  stripCodexRouteEnvironment,
} from "./CodexBurnRoute.ts";

const fixtureResolver = Layer.succeed(
  BurnRoutes.BurnRouteResolver,
  BurnRoutes.BurnRouteResolver.of({
    resolveRoute: (request) =>
      Effect.succeed(
        request.routeId === "included-api"
          ? { envOverlay: { OPENAI_API_KEY: "sk-proj-route-fixture" }, strip: [] }
          : { envOverlay: {}, strip: ["OPENAI_API_KEY", "OPENAI_BASE_URL"] },
      ),
  }),
);

it.effect("gives an included-API thread its own key-backed provider and a plan thread none", () =>
  Effect.gen(function* () {
    const resolver = yield* BurnRoutes.BurnRouteResolver;
    const instanceId = ProviderInstanceId.make("codex");
    const route = (routeId: string | undefined) =>
      resolver.resolveRoute({ instanceId, routeId, environment: [] });
    const included = CodexAdapterV2.codexThreadRuntimeParams({
      threadId: ThreadId.make("thread-included"),
      mcpSession: undefined,
      modelSelection: { model: "gpt-5.4" },
      route: codexRouteThreadParams(yield* route("included-api")),
    });
    assert.equal(included.modelProvider, CODEX_ROUTE_PROVIDER_ID);
    assert.deepStrictEqual(included.config[`model_providers.${CODEX_ROUTE_PROVIDER_ID}`], {
      name: "OpenAI API",
      base_url: "https://api.openai.com/v1",
      wire_api: "responses",
      requires_openai_auth: false,
      experimental_bearer_token: "sk-proj-route-fixture",
    });
    const plan = CodexAdapterV2.codexThreadRuntimeParams({
      threadId: ThreadId.make("thread-plan"),
      mcpSession: undefined,
      modelSelection: { model: "gpt-5.4" },
      route: codexRouteThreadParams(yield* route("plan")),
    });
    assert.isUndefined(plan.modelProvider);
    assert.isFalse(JSON.stringify(plan).includes("sk-proj-route-fixture"));
    // The shared app-server keeps no ambient key, and the logged frame never shows the route's.
    assert.deepStrictEqual(
      stripCodexRouteEnvironment(
        { PATH: "/usr/bin", OPENAI_API_KEY: "sk-ambient" },
        yield* route(undefined),
      ),
      { PATH: "/usr/bin" },
    );
    const writes: Array<unknown> = [];
    const log = CodexAdapterV2.makeCodexAppServerProtocolLogger({
      nativeEventLogger: {
        filePath: "/tmp/events.log",
        write: (event) =>
          Effect.sync(() => {
            writes.push(event);
          }),
        close: () => Effect.void,
      },
      providerSessionId: ProviderSessionId.make("provider-session-route"),
    });
    assert.isDefined(log);
    yield* log!({
      direction: "outgoing",
      stage: "decoded",
      payload: { id: 1, method: "thread/start", params: included },
    });
    assert.equal(writes.length, 1);
    assert.isFalse(JSON.stringify(writes).includes("sk-proj-route-fixture"));
  }).pipe(Effect.provide(fixtureResolver)),
);
