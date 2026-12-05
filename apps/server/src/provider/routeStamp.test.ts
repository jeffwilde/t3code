import { ProviderDriverKind, ProviderInstanceId, type ServerProvider } from "@t3tools/contracts";
import { withHarnessRoutes, piRoutes } from "@t3tools/provider-core/server/harnessRoutes";
import { assert, it } from "@effect/vitest";

import { withDefaultRoute } from "../fleet/FleetDelivery.ts";
import { stampNewChatRoute } from "./routeStamp.ts";

const codex = {
  instanceId: ProviderInstanceId.make("codex"),
  driver: ProviderDriverKind.make("codex"),
  burnRoutes: true,
  checkedAt: "2026-12-05T00:00:00.000Z",
  models: [],
  usageLimits: {
    checkedAt: "2026-12-05T00:00:00.000Z",
    windows: [],
    routes: [
      {
        id: "plan",
        kind: "plan",
        label: "ChatGPT plan",
        windowIds: [],
        setup: { state: "ready" },
        credentialScope: "per-host",
        selectable: true,
      },
    ],
  },
} as unknown as ServerProvider;
const selection = { instanceId: ProviderInstanceId.make("codex"), model: "gpt-6.2" };

it("a new chat carries the default for new chats, and keeps its own pick", () => {
  assert.deepStrictEqual(stampNewChatRoute(selection, codex, { defaultRouteId: "included-api" }), {
    ...selection,
    routeId: "included-api",
  });
  assert.deepStrictEqual(stampNewChatRoute(selection, codex, undefined).routeId, "plan");
  assert.deepStrictEqual(
    stampNewChatRoute({ ...selection, routeId: "plan" }, codex, { defaultRouteId: "included-api" })
      .routeId,
    "plan",
  );
});

it("in Pi, the default route of the model's family moves the model to that provider id", () => {
  const pi = withHarnessRoutes(
    {
      instanceId: ProviderInstanceId.make("pi"),
      driver: ProviderDriverKind.make("pi"),
      checkedAt: "2026-12-05T00:00:00.000Z",
      models: [{ slug: "openai-codex/gpt-6.2" }, { slug: "openai/gpt-6.2" }],
    } as unknown as ServerProvider,
    piRoutes([{ providerId: "openai-codex", kind: "oauth" }], { OPENAI_API_KEY: "k" }),
  );
  const chat = { instanceId: ProviderInstanceId.make("pi"), model: "openai-codex/gpt-6.2" };
  assert.deepStrictEqual(stampNewChatRoute(chat, pi, { defaultRouteId: "openai-api" }), {
    ...chat,
    model: "openai/gpt-6.2",
    routeId: "openai-api",
  });
  assert.deepStrictEqual(stampNewChatRoute(chat, pi, undefined).routeId, "openai-plan");
});

it("changing the default for new chats records what older chats keep spending", () => {
  const instance: { driver: string; defaultRouteId?: string; unstampedRouteId?: string } = {
    driver: "codex",
  };
  const first = withDefaultRoute(instance, "included-api");
  assert.deepStrictEqual<unknown>(first, {
    driver: "codex",
    unstampedRouteId: "plan",
    defaultRouteId: "included-api",
  });
  // A later change never moves them again.
  assert.deepStrictEqual<unknown>(withDefaultRoute(first, "plan"), {
    driver: "codex",
    unstampedRouteId: "plan",
  });
});
