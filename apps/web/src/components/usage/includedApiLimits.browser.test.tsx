import {
  EnvironmentId,
  INCLUDED_API_WINDOW_ID,
  ProviderDriverKind,
  ProviderInstanceId,
  type ServerProvider,
  type ServerProviderUsageWindow,
} from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { AppAtomRegistryProvider } from "../../rpc/atomRegistry";
import { render } from "../../../test/render";
import { ThreadDetailsUsage } from "../chat/ThreadDetailsUsage";
import { UsageLimitsPooled } from "./UsageLimitsPooled";

const now = Date.parse("2026-10-30T12:00:00.000Z");
const checkedAt = "2026-10-30T11:59:00.000Z";
const environmentId = EnvironmentId.make("included-api");

function window(
  fields: Pick<ServerProviderUsageWindow, "id" | "kind" | "label" | "usedPercent"> &
    Partial<ServerProviderUsageWindow>,
): ServerProviderUsageWindow {
  return fields;
}

function provider(
  instanceId: string,
  driver: string,
  displayName: string,
  windows: readonly ServerProviderUsageWindow[],
): ServerProvider {
  return {
    instanceId: ProviderInstanceId.make(instanceId),
    driver: ProviderDriverKind.make(driver),
    displayName,
    enabled: true,
    installed: true,
    version: null,
    status: "ready",
    auth: { status: "authenticated", email: `${instanceId}@example.com` },
    checkedAt,
    models: [],
    slashCommands: [],
    skills: [],
    ...(windows.length > 0 ? { usageLimits: { checkedAt, windows } } : {}),
  };
}

const includedApi = window({
  id: INCLUDED_API_WINDOW_ID,
  kind: "monthly",
  label: "Included API",
  usedPercent: 0,
  meter: "amount",
  remainingAmount: "62500.00",
});

const exhaustedPlan = [
  window({
    id: "primary",
    kind: "session",
    label: "Session",
    usedPercent: 100,
    resetsAt: "2026-10-30T17:00:00.000Z",
    windowDurationMins: 300,
  }),
  window({
    id: "secondary",
    kind: "weekly",
    label: "Weekly",
    usedPercent: 100,
    resetsAt: "2026-11-06T12:00:00.000Z",
    windowDurationMins: 10080,
  }),
];

function presentations(providers: readonly ServerProvider[]) {
  return new Map([
    [
      environmentId,
      {
        entry: { target: { label: "This computer" } },
        serverConfig: { providers },
      },
    ],
  ]);
}

describe("included API allowance limits", () => {
  it("shows the included API amount beside exhausted plan windows and the spend cap", async () => {
    await using screen = await render(
      <AppAtomRegistryProvider>
        <UsageLimitsPooled
          now={now}
          presentations={presentations([
            provider("codex", "codex", "Codex", [
              ...exhaustedPlan,
              includedApi,
              window({
                id: "individual",
                kind: "monthly",
                label: "Monthly credit limit",
                usedPercent: 1,
              }),
            ]),
            provider("claude", "claudeAgent", "Claude", [
              window({
                id: "five_hour",
                kind: "session",
                label: "Session",
                usedPercent: 20,
                resetsAt: "2026-10-30T17:00:00.000Z",
                windowDurationMins: 300,
              }),
              window({
                id: "monthly_spend",
                kind: "monthly",
                label: "Monthly spend",
                usedPercent: 4,
              }),
            ]),
          ])}
        />
      </AppAtomRegistryProvider>,
    );

    const amount = screen.getByRole("button", { name: "Codex: 62500.00" });
    await expect.element(amount).toBeVisible();
    await expect.element(screen.getByText("Included API")).toBeVisible();
    await expect.element(screen.getByText("Monthly credit limit")).toBeVisible();
    await expect.element(screen.getByText("Monthly spend")).toBeVisible();
    await expect.element(screen.getByText("Weekly")).toBeVisible();
    await expect.element(screen.getByRole("button", { name: /Codex: 99% left/ })).toBeVisible();
    await expect.element(screen.getByRole("button", { name: /Claude: 96% left/ })).toBeVisible();
    expect(screen.container.textContent?.match(/Included API/g)).toHaveLength(1);
    expect(
      [...screen.container.querySelectorAll("[aria-label]")]
        .map((node) => node.getAttribute("aria-label"))
        .filter((label) => label?.startsWith("Codex: 0% left")),
    ).toHaveLength(2);
    expect(amount.element().getAttribute("aria-label")).not.toContain("%");

    const fill = amount.element().querySelector("div[style*='width']");
    expect(fill?.getAttribute("style")).toContain("width: 0%");

    await amount.click();
    const details = screen.getByText("Left", { exact: true });
    await expect.element(details).toBeVisible();
    expect(details.element().parentElement?.textContent).toBe("Left62500.00");
  });

  it("shows an included API row on a bound harness thread without a percent bar", async () => {
    const codex = provider("codex", "codex", "Codex", [...exhaustedPlan, includedApi]);
    const opencode = provider("opencode", "opencode", "OpenCode", [
      window({
        id: "budget",
        kind: "session",
        label: "Session",
        usedPercent: 100,
        resetsAt: "2026-10-30T17:00:00.000Z",
        windowDurationMins: 300,
      }),
    ]);
    await using screen = await render(
      <AppAtomRegistryProvider>
        <ThreadDetailsUsage
          environmentId={environmentId}
          providerInstanceId={opencode.instanceId}
          model="openai/gpt-5"
          providers={[codex, opencode]}
          sources={[]}
          includedApiAllowances={[
            {
              source: "codex",
              providerInstanceId: opencode.instanceId,
              modelIds: ["openai/gpt-5"],
            },
          ]}
        />
      </AppAtomRegistryProvider>,
    );

    const api = screen.getByRole("link", { name: "Included API: 62500.00" });
    const session = screen.getByRole("link", { name: /Session: 0% left/ });
    await expect.element(api).toBeVisible();
    await expect.element(session).toBeVisible();
    expect(api.element().querySelector("[class*='h-[3px]']")).toBeNull();
    expect(session.element().querySelector("[class*='h-[3px]']")).not.toBeNull();
  });
});
