import { ProviderDriverKind, ProviderInstanceId, type ServerProvider } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  credentialsFromAuthJson,
  harnessRoutesOf,
  openCodeRoutes,
  piRoutes,
  routeForModel,
  slugOnRoute,
  withHarnessRoutes,
} from "./harnessRoutes.ts";

const pi = piRoutes(
  credentialsFromAuthJson(
    JSON.stringify({
      "openai-codex": { type: "oauth", access: "x" },
      anthropic: { type: "oauth", access: "y" },
      mistral: { type: "api_key", key: "z" },
    }),
  ),
  { OPENAI_API_KEY: "sk-test" },
);

describe("Pi routes", () => {
  it("offers the ChatGPT plan and an OpenAI key side by side, and one Anthropic route", () => {
    expect(pi.map((route) => [route.id, route.label, route.prefix])).toEqual([
      ["openai-plan", "ChatGPT plan", "openai-codex"],
      ["openai-api", "OpenAI API credit", "openai"],
      ["anthropic-plan", "Claude plan", "anthropic"],
      ["mistral-api", "Mistral API credit", "mistral"],
    ]);
  });

  it("uses an Anthropic key from the environment only without a stored credential", () => {
    expect(piRoutes([], { ANTHROPIC_API_KEY: "k" }).map((route) => route.id)).toEqual([
      "anthropic-api",
    ]);
  });
});

describe("OpenCode routes", () => {
  it("has one route per provider, from the stored credential first", () => {
    const routes = openCodeRoutes(
      credentialsFromAuthJson(
        JSON.stringify({ openai: { type: "oauth" }, anthropic: { type: "api", key: "k" } }),
      ),
      { OPENAI_API_KEY: "ignored", MISTRAL_API_KEY: "m" },
    );
    expect(routes.map((route) => route.id)).toEqual([
      "openai-plan",
      "anthropic-api",
      "mistral-api",
    ]);
  });
});

describe("a chat's route", () => {
  const available = ["openai-codex/gpt-6.2", "openai/gpt-6.2", "anthropic/claude-sonnet-5"];
  it("is the provider id of its model", () => {
    expect(routeForModel(pi, "openai/gpt-6.2")?.id).toBe("openai-api");
    expect(routeForModel(pi, "google/gemini")).toBeUndefined();
  });

  it("moves a model to another route of its family only where the harness offers it", () => {
    expect(slugOnRoute(pi, "openai-codex/gpt-6.2", "openai-api", available)).toBe("openai/gpt-6.2");
    expect(slugOnRoute(pi, "anthropic/claude-sonnet-5", "openai-api", available)).toBe(
      "anthropic/claude-sonnet-5",
    );
    expect(slugOnRoute(pi, "openai-codex/gpt-7", "openai-api", available)).toBe(
      "openai-codex/gpt-7",
    );
  });

  it("is declared on the snapshot with the slugs each route runs, and read back", () => {
    const snapshot = {
      instanceId: ProviderInstanceId.make("pi"),
      driver: ProviderDriverKind.make("pi"),
      checkedAt: "2026-12-05T00:00:00.000Z",
      models: available.map((slug) => ({ slug, name: slug })),
    } as unknown as ServerProvider;
    const routed = withHarnessRoutes(snapshot, pi);
    expect(routed.burnRoutes).toBe(true);
    expect(routed.usageLimits?.routes?.map((route) => [route.id, route.models])).toEqual([
      ["openai-plan", ["openai-codex/gpt-6.2"]],
      ["openai-api", ["openai/gpt-6.2"]],
      ["anthropic-plan", ["anthropic/claude-sonnet-5"]],
      ["mistral-api", []],
    ]);
    expect(harnessRoutesOf(routed).map((route) => route.prefix)).toEqual([
      "openai-codex",
      "openai",
      "anthropic",
    ]);
  });
});
