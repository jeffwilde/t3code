import {
  EnvironmentId,
  ProviderDriverKind,
  ProviderInstanceId,
  type ServerProvider,
  type ServerProviderUsageLimits,
} from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { usageAgents } from "./usageAgents.ts";

const NOW = Date.parse("2026-12-05T03:00:00.000Z");

function provider(driver: string, patch: Partial<ServerProvider> = {}): ServerProvider {
  return {
    instanceId: ProviderInstanceId.make(driver),
    driver: ProviderDriverKind.make(driver),
    enabled: true,
    installed: true,
    version: null,
    status: "ready",
    auth: { status: "authenticated", email: "jeff@example.com" },
    checkedAt: "2026-12-05T02:59:00.000Z",
    models: [],
    slashCommands: [],
    skills: [],
    setup: { canAuthenticate: true, canInstall: false },
    ...patch,
  };
}

const codexLimits = (apiState: "ready" | "needs-setup"): ServerProviderUsageLimits => ({
  checkedAt: "2026-12-05T02:59:00.000Z",
  windows: [
    {
      id: "primary",
      routeId: "plan",
      kind: "session",
      label: "Session",
      usedPercent: 12,
      windowDurationMins: 300,
      resetsAt: "2026-12-05T05:00:00.000Z",
    },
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
    ...(apiState === "ready"
      ? [
          {
            id: "included-api",
            routeId: "included-api",
            kind: "monthly" as const,
            label: "API credit",
            usedPercent: 17.5,
            meter: "amount" as const,
            remainingAmount: 412.5,
            allowanceAmount: 500,
            currency: "USD",
          },
        ]
      : []),
  ],
  routes: [
    {
      id: "plan",
      kind: "plan",
      label: "ChatGPT plan",
      windowIds: ["primary", "secondary", "codex-credits"],
      setup: { state: "ready" },
      credentialScope: "fleet-replicable",
      selectable: true,
    },
    {
      id: "included-api",
      kind: "included-api",
      label: "API credit",
      windowIds: ["included-api"],
      setup: { state: apiState },
      credentialScope: "fleet-replicable",
      selectable: apiState === "ready",
    },
  ],
});

const hosts = (entries: ReadonlyArray<readonly [string, readonly ServerProvider[]]>) =>
  new Map(
    entries.map(([label, providers]) => [
      EnvironmentId.make(label),
      { entry: { target: { label } }, serverConfig: { providers, usageLimitSources: [] } },
    ]),
  );

describe("Usage agents", () => {
  // rc14: Mistral Vibe appeared twice, once from the Mistral driver and once from the
  // registry's Vibe instance, which is the same agent.
  it("lists each agent once, in the fixed order, with the registry's Vibe as Mistral Vibe", () => {
    const vibe = provider("acpRegistry", {
      instanceId: ProviderInstanceId.make("vibe"),
      displayName: "Mistral Vibe",
    });
    const presentations = new Map([
      [
        EnvironmentId.make("apex"),
        {
          entry: { target: { label: "apex" } },
          serverConfig: {
            providers: [
              provider("pi"),
              vibe,
              provider("opencode"),
              provider("mistral"),
              provider("grok"),
              provider("codex"),
              provider("claudeAgent"),
            ],
            usageLimitSources: [],
            settings: {
              providerInstances: {
                vibe: {
                  driver: "acpRegistry",
                  config: { source: "local", commandPath: "vibe-acp" },
                },
              },
            },
          },
        },
      ],
    ]);
    const agents = usageAgents(presentations as never, NOW, "en-US");
    expect(agents.map((agent) => agent.label)).toEqual([
      "Claude",
      "Codex",
      "Grok Build",
      "Mistral Vibe",
      "OpenCode",
      "Pi",
    ]);
  });

  it("reads agents in the fixed order, whatever the hosts report first", () => {
    const agents = usageAgents(
      hosts([
        [
          "apex",
          [
            provider("pi", { auth: { status: "unauthenticated" } }),
            provider("codex", { usageLimits: codexLimits("needs-setup") }),
            provider("claudeAgent", { auth: { status: "unauthenticated" } }),
          ],
        ],
      ]),
      NOW,
      "en-US",
    );
    // rc13: Pi is listed too, in its place, even though it reports no usage of its own.
    expect(agents.map((agent) => agent.driver)).toEqual(["claudeAgent", "codex", "pi"]);
  });

  it("shows the tightest allowance and the top-up credits, rounded down", () => {
    const [codex] = usageAgents(
      hosts([["apex", [provider("codex", { usageLimits: codexLimits("needs-setup") })]]]),
      NOW,
      "en-US",
    );
    expect(codex!.signedOut).toBe(false);
    expect(codex!.lines).toEqual([
      {
        kind: "allowance",
        label: "weekly",
        value: { kind: "percent", left: 31 },
        resetsAt: Date.parse("2026-12-10T07:00:00.000Z"),
        pace: "ahead",
      },
      { kind: "top-up", credits: "191,920" },
    ]);
  });

  it("shows API credit in dollars once it is set up", () => {
    const [codex] = usageAgents(
      hosts([["apex", [provider("codex", { usageLimits: codexLimits("ready") })]]]),
      NOW,
      "en-US",
    );
    expect(codex!.lines[1]).toEqual({ kind: "api", value: { kind: "left", text: "$412.50" } });
  });

  it("asks for a sign-in instead of numbers when no host is signed in", () => {
    const [claude] = usageAgents(
      hosts([["apex", [provider("claudeAgent", { auth: { status: "unauthenticated" } })]]]),
      NOW,
      "en-US",
    );
    expect(claude!.signedOut).toBe(true);
    expect(claude!.lines).toEqual([]);
    expect(claude!.agentKey).toBe("claudeAgent");
  });

  it("names no host when every host is the same, and only the odd one when not", () => {
    const same = usageAgents(
      hosts([
        ["p1", [provider("codex", { usageLimits: codexLimits("ready") })]],
        ["apex", [provider("codex", { usageLimits: codexLimits("ready") })]],
      ]),
      NOW,
      "en-US",
    );
    expect(same[0]!.differs).toEqual([]);

    const differ = usageAgents(
      hosts([
        ["p1", [provider("codex", { usageLimits: codexLimits("ready") })]],
        ["mack", [provider("codex", { usageLimits: codexLimits("needs-setup") })]],
        ["apex", [provider("codex", { usageLimits: codexLimits("ready") })]],
      ]),
      NOW,
      "en-US",
    );
    expect(differ[0]!.differs).toEqual([
      { host: "mack", kind: "api", api: { kind: "not-set-up" } },
    ]);
  });
});
