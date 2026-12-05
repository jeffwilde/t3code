import {
  EnvironmentId,
  ProviderDriverKind,
  ProviderInstanceId,
  type ServerProvider,
} from "@t3tools/contracts";
import { expect, it } from "vite-plus/test";

import golden from "../../../../../packages/shared/src/fixtures/codex-usage-limits-apex-2026-12-05.golden.json";
import { render } from "../../../test/render";
import { UsageAgents } from "./UsageAgents";

const NOW = Date.parse("2026-12-05T03:00:00.000Z");

const codex = (): ServerProvider => ({
  instanceId: ProviderInstanceId.make("codex"),
  driver: ProviderDriverKind.make("codex"),
  enabled: true,
  installed: true,
  version: null,
  status: "ready",
  auth: { status: "authenticated", email: "jeff@example.com" },
  checkedAt: "2026-12-05T02:59:00.000Z",
  models: [],
  slashCommands: [],
  skills: [],
  usageLimits: {
    checkedAt: "2026-12-05T02:59:00.000Z",
    windows: [
      {
        id: "secondary",
        routeId: "plan",
        kind: "weekly",
        label: "Weekly",
        usedPercent: 69,
        windowDurationMins: 10080,
        resetsAt: "2026-12-10T07:00:00.000Z",
      },
      {
        id: "codex-credits",
        routeId: "plan",
        kind: "monthly",
        label: "ChatGPT top-up credits",
        usedPercent: 0,
        meter: "amount",
        remainingAmount: "191920.1341132500 credits",
      },
    ],
    routes: [
      {
        id: "plan",
        kind: "plan",
        label: "ChatGPT plan",
        windowIds: ["secondary", "codex-credits"],
        setup: { state: "ready" },
        credentialScope: "fleet-replicable",
        selectable: true,
      },
    ],
  },
});

it("shows numbers only, in the spec's formats", async () => {
  const presentations = new Map(
    ["apex", "mack"].map((label) => [
      EnvironmentId.make(label),
      {
        entry: { target: { label } },
        serverConfig: { providers: [codex()], usageLimitSources: [] },
      },
    ]),
  );
  await using screen = await render(<UsageAgents presentations={presentations} now={NOW} />);
  await expect.element(screen.getByText("Weekly")).toBeVisible();
  await expect.element(screen.getByText("31% left")).toBeVisible();
  await expect.element(screen.getByText("Resets in 5d 4h")).toBeVisible();
  // An older host words the included API usage as credits; it still reads as dollars.
  await expect.element(screen.getByText("API usage included with plan")).toBeVisible();
  await expect.element(screen.getByText("$191,920.13 left")).toBeVisible();
  const text = screen.container.textContent ?? "";
  // Identical hosts are never named, and no sign-in card or banner is shown.
  expect(text).not.toContain("apex");
  expect(text).not.toContain("Sign in to Codex");
  expect(text).not.toContain("credits left");
  expect(text).not.toContain("pace");
});

it("forecasts each limit: runs out before reset, at the rate used so far", async () => {
  const presentations = new Map([
    [
      EnvironmentId.make("apex"),
      {
        entry: { target: { label: "apex" } },
        serverConfig: { providers: [codex()], usageLimitSources: [] },
      },
    ],
  ]);
  await using screen = await render(<UsageAgents presentations={presentations} now={NOW} />);
  // 69% used in 44 of 168 hours.
  await expect
    .element(screen.getByText("Runs out in about 19h 46m, 4d 8h before reset"))
    .toBeVisible();
});

it("shows this week for agents with no plan limit, names them, and asks Claude to sign in", async () => {
  const agent = (driver: string, signedIn = true): ServerProvider => ({
    ...codex(),
    instanceId: ProviderInstanceId.make(driver),
    driver: ProviderDriverKind.make(driver),
    auth: { status: signedIn ? "authenticated" : "unauthenticated" },
    usageLimits: undefined,
  });
  const presentations = new Map([
    [
      EnvironmentId.make("apex"),
      {
        entry: { target: { label: "apex" } },
        serverConfig: {
          providers: [agent("claudeAgent", false), agent("opencode"), agent("pi")],
          usageLimitSources: [],
        },
      },
    ],
  ]);
  await using screen = await render(
    <UsageAgents
      presentations={presentations}
      now={NOW}
      week={new Map([["opencode", { totalTokens: 4_200_000, costUsd: 12.4 }]])}
    />,
  );
  await expect.element(screen.getByText("4.2M tokens · $12.40")).toBeVisible();
  await expect.element(screen.getByText("No use this week")).toBeVisible();
  await expect
    .element(screen.getByText("OpenCode and Pi don't report a plan limit."))
    .toBeVisible();
  await expect.element(screen.getByText("Not signed in")).toBeVisible();
  const text = screen.container.textContent ?? "";
  expect(text).not.toContain("Sign in to see usage");
  expect(text).not.toContain("doesn't report it");
});

// apex's real `account/rateLimits/read`, through the server (codexUsageGolden.test.ts).
it("renders apex's real Codex answer: included API usage in dollars, and free resets", async () => {
  const presentations = new Map([
    [
      EnvironmentId.make("apex"),
      {
        entry: { target: { label: "apex" } },
        serverConfig: {
          providers: [
            { ...codex(), usageLimits: golden as unknown as ServerProvider["usageLimits"] },
          ],
          usageLimitSources: [],
        },
      },
    ],
  ]);
  await using screen = await render(<UsageAgents presentations={presentations} now={NOW} />);
  await expect.element(screen.getByText("9% left")).toBeVisible();
  await expect.element(screen.getByText("API usage included with plan")).toBeVisible();
  await expect.element(screen.getByText("$191,920.13 left")).toBeVisible();
  await expect
    .element(screen.getByText("Used at standard API rates. Doesn't reset."))
    .toBeVisible();
  await expect.element(screen.getByText("Free limit resets")).toBeVisible();
  await expect.element(screen.getByText("2 available")).toBeVisible();
  await expect
    .element(screen.getByText("Each refills the weekly limit once. Expire Dec 12 and Dec 26."))
    .toBeVisible();
  const text = screen.container.textContent ?? "";
  expect(text).not.toContain("credits");
  expect(text).not.toContain("API credit");
});
