import { assert, describe, it } from "@effect/vitest";
import { ProviderInstanceId, type ServerProviderUsageLimits } from "@t3tools/contracts";
import * as Effect from "effect/Effect";

import * as BurnRoutes from "./burnRoutes.ts";
import { layer } from "./burnRoutesResolver.ts";
import {
  ANTHROPIC_INCLUDED_API,
  decodeIncludedApiKeys,
  encodeIncludedApiKeys,
  includedApiRouteState,
  OPENAI_INCLUDED_API,
  withIncludedApiKey,
  withIncludedApiRoute,
} from "./includedApiKey.ts";

const openAiKey = "sk-proj-abcdefghijklmnopqrstuvwxyz0123";
const openAiAdmin = "sk-admin-abcdefghijklmnopqrstuvwxyz0123";
const anthropicKey = "sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123";
const anthropicAdmin = "sk-ant-admin01-abcdefghijklmnopqrstuvwxyz0123";

describe("included API keys", () => {
  it("tells an API key from an admin key, for each organization", () => {
    assert.isTrue(OPENAI_INCLUDED_API.isApiKey(openAiKey));
    assert.isFalse(OPENAI_INCLUDED_API.isApiKey(openAiAdmin));
    assert.isTrue(OPENAI_INCLUDED_API.isAdminKey(openAiAdmin));
    assert.isTrue(ANTHROPIC_INCLUDED_API.isApiKey(anthropicKey));
    assert.isFalse(ANTHROPIC_INCLUDED_API.isApiKey(anthropicAdmin));
    assert.isTrue(ANTHROPIC_INCLUDED_API.isAdminKey(anthropicAdmin));
    // A Claude sign-in token is not an API key.
    assert.isFalse(ANTHROPIC_INCLUDED_API.isApiKey("sk-ant-oat01-abcdefghijklmnopqrstuvwxyz0123"));
  });

  it("shares both keys as one value and reads a bare key", () => {
    const keys = { apiKey: openAiKey, adminKey: openAiAdmin };
    assert.deepStrictEqual(
      decodeIncludedApiKeys(encodeIncludedApiKeys(keys), OPENAI_INCLUDED_API),
      keys,
    );
    assert.deepStrictEqual(decodeIncludedApiKeys(openAiKey, OPENAI_INCLUDED_API), {
      apiKey: openAiKey,
    });
    assert.isUndefined(decodeIncludedApiKeys(anthropicKey, OPENAI_INCLUDED_API));
    // A malformed admin key is dropped, not trusted.
    assert.deepStrictEqual(
      decodeIncludedApiKeys(
        JSON.stringify({ apiKey: openAiKey, adminKey: "nope" }),
        OPENAI_INCLUDED_API,
      ),
      { apiKey: openAiKey },
    );
  });
});

describe("the API credit route", () => {
  it("needs setup where the plan bundles credit, is ready with a key, and is absent otherwise", () => {
    assert.isUndefined(includedApiRouteState({ planIncludesApi: false, keys: undefined }));
    assert.deepStrictEqual(includedApiRouteState({ planIncludesApi: true, keys: undefined }), {
      setup: { state: "needs-setup", methodId: "included-api-key" },
      selectable: false,
      credentialScope: "fleet-replicable",
    });
    assert.deepStrictEqual(
      includedApiRouteState({ planIncludesApi: false, keys: { apiKey: openAiKey } }),
      { setup: { state: "ready" }, selectable: true, credentialScope: "fleet-replicable" },
    );
  });

  const limits: ServerProviderUsageLimits = {
    checkedAt: "2026-12-04T00:00:00.000Z",
    windows: [
      { id: "five_hour", kind: "session", label: "Session", usedPercent: 10, routeId: "plan" },
      // An older probe's placeholder, replaced by this host's own state.
      {
        id: "included-api",
        kind: "monthly",
        label: "Old",
        usedPercent: 0,
        routeId: "included-api",
      },
    ],
    routes: [
      {
        id: "plan",
        kind: "plan",
        label: "Plan",
        windowIds: ["five_hour"],
        setup: { state: "ready" },
        credentialScope: "fleet-replicable",
        selectable: false,
      },
      {
        id: "included-api",
        kind: "included-api",
        label: "Included API",
        windowIds: [],
        setup: { state: "unreported" },
        credentialScope: "fleet-replicable",
        selectable: false,
      },
    ],
  };

  it("adds the route and its line inside the same subscription, and makes the plan selectable", () => {
    const decorated = withIncludedApiRoute(limits, {
      state: includedApiRouteState({ planIncludesApi: true, keys: { apiKey: anthropicKey } }),
      window: {
        id: "included-api",
        routeId: "included-api",
        kind: "monthly",
        label: "API credits",
        usedPercent: 25,
        meter: "amount",
        remainingAmount: 75,
        allowanceAmount: 100,
        currency: "USD",
      },
    });
    assert.deepStrictEqual(
      decorated?.routes?.map((route) => [route.id, route.label, route.selectable, route.windowIds]),
      [
        ["plan", "Plan", true, ["five_hour"]],
        ["included-api", "API credits included with your plan", true, ["included-api"]],
      ],
    );
    assert.deepStrictEqual(
      decorated?.windows.map((window) => [window.id, window.label]),
      [
        ["five_hour", "Session"],
        ["included-api", "API credits"],
      ],
    );
  });

  it("drops the route on a plan without API credit and no key", () => {
    const decorated = withIncludedApiRoute(limits, { state: undefined, window: undefined });
    assert.deepStrictEqual(
      decorated?.routes?.map((route) => route.id),
      ["plan"],
    );
    assert.deepStrictEqual(
      decorated?.windows.map((window) => window.id),
      ["five_hour"],
    );
  });

  it.effect("hands a key entered in the app only to sessions on the route", () =>
    Effect.gen(function* () {
      const resolver = yield* BurnRoutes.BurnRouteResolver;
      const instanceId = ProviderInstanceId.make("claudeAgent");
      const environment = withIncludedApiKey([], ANTHROPIC_INCLUDED_API, { apiKey: anthropicKey });
      const route = yield* resolver.resolveRoute({
        instanceId,
        routeId: "included-api",
        environment,
      });
      assert.deepStrictEqual(route.envOverlay, { ANTHROPIC_API_KEY: anthropicKey });
      const plan = yield* resolver.resolveRoute({ instanceId, routeId: "plan", environment });
      assert.deepStrictEqual(plan.envOverlay, {});
      assert.include(plan.strip, "ANTHROPIC_API_KEY");
    }).pipe(Effect.provide(layer)),
  );
});
