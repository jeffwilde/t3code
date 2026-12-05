import {
  EnvironmentId,
  ProviderDriverKind,
  ProviderInstanceId,
  type ServerProvider,
} from "@t3tools/contracts";
import { expect, it } from "vite-plus/test";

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
  await expect.element(screen.getByText("Top-up credits")).toBeVisible();
  await expect.element(screen.getByText("191,920 credits left")).toBeVisible();
  const text = screen.container.textContent ?? "";
  // Identical hosts are never named, and no sign-in card or banner is shown.
  expect(text).not.toContain("apex");
  expect(text).not.toContain("Sign in to Codex");
});
