// @effect-diagnostics nodeBuiltinImport:off - the golden usage is read as plain JSON.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import type { ServerProviderUsageWindow } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  defaultRouteChoices,
  harnessRouteName,
  withNewChatDefault,
  formatDollars,
  formatPercentLeft,
  perChatChoiceText,
  routeInventoryRow,
  routeName,
} from "./routeWording";

function gt(strings: TemplateStringsArray, ...values: Array<Record<string, unknown>>): string {
  return strings.reduce(
    (out, part, index) =>
      out + part + (index < values.length ? String(Object.values(values[index]!)[0]) : ""),
    "",
  );
}
const say = gt as never;

const weekly = (usedPercent: number): ServerProviderUsageWindow => ({
  id: "secondary",
  kind: "weekly",
  label: "Weekly",
  usedPercent,
  routeId: "plan",
});

describe("route names", () => {
  it.each([
    ["claudeAgent", "plan", "Claude plan"],
    ["codex", "plan", "ChatGPT plan"],
    ["mistral", "vibe", "Mistral Vibe plan"],
    ["claudeAgent", "included-api", "API credit"],
    ["codex", "included-api", "API credit"],
    ["mistral", "api", "API credit"],
  ])("%s %s reads %s", (driver, id, name) => {
    expect(routeName(driver, { id, label: "host's own words" }, say)).toBe(name);
  });

  it("keeps the host's name for any other way to pay", () => {
    expect(routeName("codex", { id: "cliproxy", label: "Via OpenCode" }, say)).toBe("Via OpenCode");
  });
});

describe("numbers", () => {
  it("writes dollars with two decimals and separators, never US$", () => {
    expect(formatDollars(412.5)).toBe("$412.50");
    expect(formatDollars(1234567.891, "USD")).toBe("$1,234,567.89");
  });

  it("rounds the share left down, with <1% for a sliver and 0% only when spent", () => {
    expect(formatPercentLeft(68.6)).toBe("31%");
    expect(formatPercentLeft(99.5)).toBe("<1%");
    expect(formatPercentLeft(100)).toBe("0%");
  });
});

describe("the Billing inventory", () => {
  const NOW = Date.parse("2026-12-05T08:00:00.000Z");

  it("puts the way to pay left and what is left right, with the reset, and no sign-in state", () => {
    expect(
      routeInventoryRow(
        {
          driver: "codex",
          route: { id: "plan", label: "Plan", kind: "plan" },
          hosts: 4,
          ready: 4,
          needsSetup: false,
          windows: [weekly(91)],
          allowance: { left: 9, label: "weekly", resetsAt: NOW + (4 * 24 + 14) * 3_600_000 },
          now: NOW,
        },
        say,
      ),
    ).toEqual({
      label: "ChatGPT plan",
      value: "9% left · resets in 4d 14h",
      text: "ChatGPT plan · 9% left · resets in 4d 14h",
      setUp: false,
    });
  });

  it("offers Set up for API credit nobody has set up", () => {
    expect(
      routeInventoryRow(
        {
          driver: "codex",
          route: { id: "included-api", label: "API", kind: "included-api" },
          hosts: 4,
          ready: 0,
          needsSetup: true,
          windows: [],
        },
        say,
      ),
    ).toEqual({
      label: "API credit",
      value: "Not set up",
      text: "API credit · Not set up",
      setUp: true,
    });
  });

  it("shows what is left of API credit that is set up everywhere", () => {
    expect(
      routeInventoryRow(
        {
          driver: "claudeAgent",
          route: { id: "included-api", label: "API", kind: "included-api" },
          hosts: 4,
          ready: 4,
          needsSetup: false,
          windows: [
            {
              id: "included-api",
              kind: "monthly",
              label: "API",
              usedPercent: 0,
              meter: "amount",
              remainingAmount: 412.5,
              currency: "USD",
              routeId: "included-api",
            },
          ],
        },
        say,
      ).value,
    ).toBe("$412.50 left");
  });

  it("does not repeat where the plan is signed in", () => {
    expect(
      routeInventoryRow(
        {
          driver: "claudeAgent",
          route: { id: "plan", label: "Plan", kind: "plan" },
          hosts: 4,
          ready: 3,
          needsSetup: false,
          windows: [],
        },
        say,
      ).text,
    ).toBe("Claude plan");
  });

  it("explains the per-chat choice only when there is one", () => {
    expect(perChatChoiceText(1, say)).toBeUndefined();
    expect(perChatChoiceText(2, say)).toBe(
      "Each chat uses the plan or API credit. Pick it in the model picker.",
    );
  });
});

describe("the default for new chats", () => {
  const host = (state: "ready" | "needs-setup") => ({
    environmentId: "apex" as never,
    label: "apex",
    instanceId: "codex" as never,
    setup: { state },
    selectable: true,
  });
  const route = (
    id: string,
    kind: "plan" | "included-api" | "via-harness",
    state: "ready" | "needs-setup",
  ) => ({ id, kind, selectable: true, setup: { state }, hosts: [host(state)] });

  it("offers only routes that can pay somewhere and that a chat applies itself", () => {
    const choices = defaultRouteChoices([
      route("plan", "plan", "ready"),
      route("included-api", "included-api", "ready"),
      route("cliproxy", "via-harness", "ready"),
    ]);
    expect(choices.map((choice) => choice.id)).toEqual(["plan", "included-api"]);
  });

  it("offers no choice while API credit is not set up", () => {
    const choices = defaultRouteChoices([
      route("plan", "plan", "ready"),
      route("included-api", "included-api", "needs-setup"),
    ]);
    expect(choices.map((choice) => choice.id)).toEqual(["plan"]);
  });
});

describe("OpenCode and Pi routes", () => {
  it("say whose plan or key it is, and the picker's short form", () => {
    expect(harnessRouteName("openai-plan", say)).toBe("ChatGPT plan");
    expect(harnessRouteName("anthropic-api", say)).toBe("Anthropic API credit");
    expect(harnessRouteName("anthropic-api", say, { short: true })).toBe("API credit");
    expect(harnessRouteName("plan", say)).toBeUndefined();
  });
});

describe("changing the default for new chats", () => {
  it("records once what older chats keep spending", () => {
    const instance: { driver: string; defaultRouteId?: string; unstampedRouteId?: string } = {
      driver: "codex",
    };
    const first = withNewChatDefault(instance, "included-api");
    expect(first).toEqual({
      driver: "codex",
      unstampedRouteId: "plan",
      defaultRouteId: "included-api",
    });
    expect(withNewChatDefault(first, "plan")).toEqual({
      driver: "codex",
      unstampedRouteId: "plan",
    });
  });
});

// apex's real `account/rateLimits/read`, through the server (codexUsageGolden.test.ts): the Codex
// page's Billing has the ChatGPT plan only. Credits extend usage; they are no way to pay or key.
describe("Codex Billing from apex's real answer", () => {
  const golden = JSON.parse(
    NodeFS.readFileSync(
      NodePath.join(
        import.meta.dirname,
        "../../../../../packages/shared/src/fixtures/codex-usage-limits-apex-2026-12-05.golden.json",
      ),
      "utf8",
    ),
  ) as {
    readonly windows: ServerProviderUsageWindow[];
    readonly routes: { id: string; label: string; kind: string; windowIds: string[] }[];
  };
  it("lists the ChatGPT plan, and no dollars or API key row for Codex credits", () => {
    const rows = golden.routes.map((route) =>
      routeInventoryRow(
        {
          driver: "codex",
          route,
          hosts: 1,
          ready: 1,
          needsSetup: false,
          windows: golden.windows.filter((window) => route.windowIds.includes(window.id)),
        },
        say,
      ),
    );
    expect(rows.map((row) => [row.label, row.value])).toEqual([
      ["ChatGPT plan", "9% left this week"],
    ]);
    expect(rows.map((row) => row.text).join(" ")).not.toMatch(/\$|API usage included/);
    expect(rows.some((row) => row.setUp)).toBe(false);
  });
});
