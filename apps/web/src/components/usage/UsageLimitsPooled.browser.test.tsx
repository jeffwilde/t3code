import {
  EnvironmentId,
  ProviderDriverKind,
  ProviderInstanceId,
  type ServerProvider,
} from "@t3tools/contracts";
import { CHATGPT_USAGE_URL } from "@t3tools/shared/usageLimits";
import { describe, expect, it } from "vite-plus/test";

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
