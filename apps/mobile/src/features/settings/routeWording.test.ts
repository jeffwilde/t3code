import type { ServerProviderUsageWindow } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  defaultRouteChoices,
  harnessRouteName,
  withNewChatDefault,
  formatDollars,
  formatPercentLeft,
  oneRoutePerChatText,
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
  it("says where the plan is signed in and what is left this week", () => {
    expect(
      routeInventoryRow(
        {
          driver: "codex",
          route: { id: "plan", label: "Plan", kind: "plan" },
          hosts: 4,
          ready: 4,
          needsSetup: false,
          windows: [weekly(68.6)],
        },
        say,
      ),
    ).toEqual({
      text: "ChatGPT plan · Signed in on all 4 hosts · 31% left this week",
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
    ).toEqual({ text: "API credit · Not set up", setUp: true });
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
      ),
    ).toEqual({ text: "API credit · $412.50 left", setUp: false });
  });

  it("says a plan signed in on some hosts only", () => {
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
    ).toBe("Claude plan · Signed in on 3 of 4 hosts");
  });

  it("says plainly that each harness pays one way per chat", () => {
    expect(oneRoutePerChatText("Pi", say)).toBe("Pi pays one way per chat");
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
