import {
  EnvironmentId,
  ProviderDriverKind,
  ProviderInstanceId,
  type ServerProvider,
} from "@t3tools/contracts";
import { CHATGPT_USAGE_URL } from "@t3tools/shared/usageLimits";
import { describe, expect, it, vi } from "vite-plus/test";

import "~/index.css";

import golden from "../../../../../packages/shared/src/fixtures/codex-usage-limits-apex-2026-12-05.golden.json";
import { render } from "../../../test/render";
import { UsageLimitsPooled } from "./UsageLimitsPooled";

const checkedAt = "2026-10-25T16:00:00.000Z";

function managedChatGpt(instanceId: string, displayName: string): ServerProvider {
  return {
    instanceId: ProviderInstanceId.make(instanceId),
    driver: ProviderDriverKind.make("codex"),
    displayName,
    enabled: true,
    installed: true,
    version: "0.164.0",
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt,
    models: [],
    slashCommands: [],
    skills: [],
    usageLimits: {
      checkedAt,
      windows: [],
      unavailable: { reason: "unsupported", message: "Track usage in ChatGPT." },
      externalUsage: { label: "ChatGPT usage", url: CHATGPT_USAGE_URL },
    },
  };
}

describe("UsageLimitsPooled ChatGPT usage card", () => {
  it("names the managed connections it covers", async () => {
    const presentations = new Map([
      [
        EnvironmentId.make("desk"),
        {
          entry: { target: { label: "Desk" } },
          serverConfig: {
            providers: [
              managedChatGpt("chatgpt_work", "ChatGPT Work"),
              managedChatGpt("chatgpt_personal", "ChatGPT Personal"),
            ],
          },
        },
      ],
    ]);
    await using screen = await render(
      <UsageLimitsPooled presentations={presentations} now={Date.parse(checkedAt)} />,
    );

    await expect
      .element(screen.getByText("ChatGPT Work on Desk, ChatGPT Personal on Desk"))
      .toBeVisible();
    await expect
      .element(screen.getByText("View usage in ChatGPT with your connected account."))
      .toBeVisible();
  });
});

describe("UsageLimitsPooled next refill", () => {
  it("skips elapsed resets while waiting for refreshed account data", async () => {
    function account(instanceId: string, usedPercent: number, resetsAt: string): ServerProvider {
      return {
        ...managedChatGpt(instanceId, instanceId),
        usageLimits: {
          checkedAt,
          windows: [{ id: "weekly", label: "Weekly", kind: "weekly", usedPercent, resetsAt }],
        },
      };
    }
    const presentations = new Map([
      [
        EnvironmentId.make("desk"),
        {
          entry: { target: { label: "Desk" } },
          serverConfig: {
            providers: [
              account("Work", 20, "2026-10-25T17:00:00.000Z"),
              account("Personal", 60, "2026-10-25T18:00:00.000Z"),
            ],
          },
        },
      ],
    ]);
    await using screen = await render(
      <UsageLimitsPooled presentations={presentations} now={Date.parse("2026-10-25T17:30:00Z")} />,
    );
    await expect.element(screen.getByText("↻ +30%", { exact: true })).toBeVisible();
    await expect.element(screen.getByText("↻ +30% in 30m")).toBeVisible();

    await screen.rerender(
      <UsageLimitsPooled presentations={presentations} now={Date.parse("2026-10-25T18:00:00Z")} />,
    );
    await expect.element(screen.getByText(/^↻ \+\d+%$/)).not.toBeInTheDocument();
  });
});

// apex's real `account/rateLimits/read`, through the server (codexUsageGolden.test.ts).
it("renders apex's real Codex answer as the Codex app does: weekly, resets, credits", async () => {
  const codex: ServerProvider = {
    ...managedChatGpt("codex", "Codex"),
    auth: { status: "authenticated", email: "jeff@example.com" },
    usageLimits: golden as unknown as ServerProvider["usageLimits"],
  };
  const presentations = new Map([
    [
      EnvironmentId.make("apex"),
      {
        entry: { target: { label: "apex" } },
        serverConfig: { providers: [codex], usageLimitSources: [] },
      },
    ],
  ]);
  await using screen = await render(
    <UsageLimitsPooled
      presentations={presentations}
      now={Date.parse("2026-12-05T12:00:00.000Z")}
    />,
  );
  await expect.element(screen.getByText("Weekly")).toBeVisible();
  await expect.element(screen.getByText("Full limit resets: 2, expires Dec 12")).toBeVisible();
  await expect.element(screen.getByText("191,920 credits")).toBeVisible();
  await expect
    .element(screen.getByText("Credits extend usage beyond your plan limits."))
    .toBeVisible();
  const text = screen.container.textContent ?? "";
  expect(text).toContain("9%");
  expect(text).not.toContain("$");
  expect(text).not.toContain("Claude plan limits need one host signed in");
  for (const filler of [
    "API usage included",
    "standard API rates",
    "Billing",
    "ways to pay",
    "This week",
    "No use this week",
    "Mistral AI Studio API key",
    "Forecast",
  ]) {
    expect(text).not.toContain(filler);
  }
});

it("asks for claude-host-login when no host can read Claude plan limits", async () => {
  const unread: ServerProvider["usageLimits"] = {
    checkedAt,
    windows: [],
    unavailable: {
      reason: "unsupported",
      message: "Plan limits are read by a host signed in with the full Claude login.",
    },
  };
  const claude = (label: string, os: string): [EnvironmentId, object] => [
    EnvironmentId.make(label),
    {
      entry: { target: { label } },
      connection: { phase: "connected" },
      serverConfig: {
        environment: { platform: { os } },
        providers: [
          {
            instanceId: ProviderInstanceId.make("claudeAgent"),
            driver: ProviderDriverKind.make("claudeAgent"),
            enabled: true,
            installed: true,
            version: null,
            status: "ready",
            auth: { status: "authenticated" },
            checkedAt,
            models: [],
            slashCommands: [],
            skills: [],
            usageLimits: unread,
          },
        ],
      },
    },
  ];
  await using screen = await render(
    <UsageLimitsPooled
      presentations={
        new Map([
          claude("p1", "linux"),
          claude("apex", "linux"),
          claude("mack", "darwin"),
          claude("macked", "darwin"),
        ]) as never
      }
      now={Date.parse(checkedAt)}
    />,
  );
  await expect
    .element(
      screen.getByText("Claude plan limits need one host signed in with the full Claude login."),
    )
    .toBeVisible();
  using navigate = vi.spyOn(screen.router!, "navigate").mockResolvedValue(undefined);
  await screen.getByRole("button", { name: "Sign in" }).click();
  expect(navigate).toHaveBeenCalledWith(
    expect.objectContaining({
      to: "/settings/providers",
      search: expect.objectContaining({
        agent: "claudeAgent",
        signIn: true,
        methodId: "claude-host-login",
        signInHost: EnvironmentId.make("apex"),
      }),
    }),
  );
});

it("gives a Weekly card the stable limit test ids, in order", async () => {
  const codex: ServerProvider = {
    ...managedChatGpt("codex", "Codex"),
    auth: { status: "authenticated", email: "jeff@example.com" },
    usageLimits: {
      checkedAt,
      windows: [
        {
          id: "weekly",
          routeId: "plan",
          kind: "weekly",
          label: "Weekly",
          usedPercent: 17,
          windowDurationMins: 10080,
          resetsAt: "2026-12-09T12:00:00.000Z",
        },
      ],
    },
  };
  await using screen = await render(
    <UsageLimitsPooled
      presentations={
        new Map([
          [
            EnvironmentId.make("apex"),
            {
              entry: { target: { label: "apex" } },
              serverConfig: { providers: [codex], usageLimitSources: [] },
            },
          ],
        ])
      }
      now={Date.parse("2026-12-05T12:00:00.000Z")}
    />,
  );
  const card = [...screen.container.querySelectorAll("[data-testid='limit-window']")].find((node) =>
    node.textContent?.includes("Weekly"),
  );
  const ids = [...(card?.querySelectorAll("[data-testid]") ?? [])].map((node) =>
    node.getAttribute("data-testid"),
  );
  expect(ids).toEqual([
    "limit-figure",
    "limit-unit",
    "limit-pace",
    "limit-bar",
    "limit-pace-marker",
    "limit-account",
    "limit-percent",
    "limit-reset",
  ]);
});
