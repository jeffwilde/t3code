import {
  ProviderDriverKind,
  ProviderInstanceId,
  type ServerProvider,
  type ServerProviderUsageLimits,
  type UsageLimitSourceSnapshot,
  UsageLimitSourceId,
} from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  poolSources,
  resolveThreadDetailsLimits,
  resolveThreadHttpQuotas,
} from "./ThreadDetailsUsage.logic";

const now = Date.parse("2026-10-30T12:00:00.000Z");
const checkedAt = "2026-10-30T11:59:00.000Z";
const claude = ProviderDriverKind.make("claudeAgent");
const codex = ProviderDriverKind.make("codex");
const instanceId = ProviderInstanceId.make("claudeAgent");

function limitsAt(usedPercent: number): ServerProviderUsageLimits {
  return {
    checkedAt,
    windows: [
      {
        id: "five_hour",
        kind: "session",
        label: "Session",
        usedPercent,
        windowDurationMins: 300,
        resetsAt: "2026-10-30T13:17:00.000Z",
      },
    ],
  };
}

const unsupported: ServerProviderUsageLimits = {
  checkedAt,
  windows: [],
  unavailable: { reason: "unsupported" },
};

function claudeInstance(usageLimits: ServerProviderUsageLimits): ServerProvider {
  return {
    instanceId,
    driver: claude,
    enabled: true,
    installed: true,
    version: null,
    status: "ready",
    auth: {
      status: "authenticated",
      type: "customEndpoint",
      label: "Custom API endpoint",
      endpoint: "http://127.0.0.1:8317",
    },
    checkedAt,
    models: [],
    slashCommands: [],
    skills: [],
    usageLimits,
  };
}

interface HubAccountInput {
  readonly id: string;
  readonly driver?: ProviderDriverKind;
  readonly models?: readonly string[];
  readonly limits: ServerProviderUsageLimits;
}

function hub(
  label: string,
  accounts: readonly HubAccountInput[],
  origin = "http://127.0.0.1:8317",
): UsageLimitSourceSnapshot {
  return {
    id: UsageLimitSourceId.make(label),
    kind: "cliproxy",
    label,
    origin,
    checkedAt,
    accounts: accounts.map((account) => ({
      id: account.id,
      driver: account.driver ?? claude,
      ...(account.models ? { models: account.models } : {}),
      usageLimits: account.limits,
    })),
  };
}

function shown(
  own: ServerProviderUsageLimits,
  sources: readonly UsageLimitSourceSnapshot[],
  model: string | null,
) {
  const resolved = resolveThreadDetailsLimits(
    instanceId,
    model,
    [claudeInstance(own)],
    sources,
    now,
  );
  if (resolved?.kind !== "pool") return resolved;
  return {
    kind: resolved.kind,
    rows: resolved.windows.map((window) => ({
      label: window.label,
      left: window.remainingPercent,
      accounts: window.members.length,
      from: poolSources(window),
    })),
  };
}

describe("resolveThreadDetailsLimits", () => {
  it("keeps an instance's failed reading instead of a hub it is not sent to", () => {
    const failed: ServerProviderUsageLimits = {
      checkedAt,
      windows: [],
      unavailable: { reason: "probeFailed" },
    };
    const direct = { ...claudeInstance(failed), auth: { status: "authenticated" as const } };
    const elsewhere = claudeInstance(unsupported);
    const readableHub = hub("Hub", [{ id: "a.json", limits: limitsAt(20) }]);
    const otherHub = hub("Other", [{ id: "a.json", limits: limitsAt(20) }], "http://hub");
    expect(resolveThreadDetailsLimits(instanceId, null, [direct], [readableHub], now)).toEqual({
      kind: "instance",
      limits: failed,
    });
    expect(resolveThreadDetailsLimits(instanceId, null, [elsewhere], [otherHub], now)).toEqual({
      kind: "instance",
      limits: unsupported,
    });
  });

  it("pools only the accounts the hub routes the model to, even of another driver", () => {
    const sources = [
      hub("Hub", [
        { id: "a.json", models: ["claude-opus-5-5"], limits: limitsAt(10) },
        { id: "c.json", driver: codex, models: ["gpt-5.6-sol"], limits: limitsAt(30) },
      ]),
    ];
    expect(shown(unsupported, sources, "gpt-5.6-sol[1m]")).toEqual({
      kind: "pool",
      rows: [{ label: "Session", left: 70, accounts: 1, from: { hubs: ["Hub"], signedIn: false } }],
    });
  });

  it("appends the included API row for a bound model and leaves an unbound model alone", () => {
    const opencodeId = ProviderInstanceId.make("opencode");
    const included = {
      id: "included-api",
      kind: "monthly" as const,
      label: "Included API",
      usedPercent: 0,
      meter: "amount" as const,
      remainingAmount: "62500.00",
    };
    const codexProvider: ServerProvider = {
      instanceId: ProviderInstanceId.make("codex"),
      driver: codex,
      enabled: true,
      installed: true,
      version: null,
      status: "ready",
      auth: { status: "authenticated" },
      checkedAt,
      models: [],
      slashCommands: [],
      skills: [],
      usageLimits: { checkedAt, windows: [included] },
    };
    const openCode: ServerProvider = {
      instanceId: opencodeId,
      driver: ProviderDriverKind.make("opencode"),
      enabled: true,
      installed: true,
      version: null,
      status: "ready",
      auth: { status: "authenticated" },
      checkedAt,
      models: [],
      slashCommands: [],
      skills: [],
    };
    const allowances = [
      { source: "codex" as const, providerInstanceId: opencodeId, modelIds: ["openai/gpt-5"] },
    ];
    expect(
      resolveThreadDetailsLimits(
        opencodeId,
        "openai/gpt-5",
        [openCode, codexProvider],
        [],
        now,
        allowances,
      ),
    ).toEqual({ kind: "instance", limits: { checkedAt, windows: [included] } });
    const own = limitsAt(4);
    expect(
      resolveThreadDetailsLimits(
        opencodeId,
        "openai/gpt-5",
        [{ ...openCode, usageLimits: own }, codexProvider],
        [],
        now,
        allowances,
      ),
    ).toEqual({ kind: "instance", limits: { ...own, windows: [...own.windows, included] } });
    expect(
      resolveThreadDetailsLimits(
        opencodeId,
        "openai/gpt-5.5",
        [openCode, codexProvider],
        [],
        now,
        allowances,
      ),
    ).toBeNull();

    const routed = {
      ...openCode,
      auth: {
        status: "authenticated" as const,
        type: "customEndpoint" as const,
        label: "Custom API endpoint",
        endpoint: "http://127.0.0.1:8317",
      },
      usageLimits: unsupported,
    };
    const pooled = resolveThreadDetailsLimits(
      opencodeId,
      "openai/gpt-5",
      [routed, codexProvider],
      [
        hub("Hub", [
          {
            id: "a.json",
            driver: ProviderDriverKind.make("opencode"),
            models: ["openai/gpt-5"],
            limits: limitsAt(10),
          },
        ]),
      ],
      now,
      allowances,
    );
    expect(pooled?.kind).toBe("pool");
    if (pooled?.kind === "pool") {
      expect(pooled.windows.map((window) => window.label)).toEqual(["Session"]);
      expect(pooled.includedApi).toEqual(included);
    }
  });
});

describe("Mistral allowance rows on another harness", () => {
  it("shows the API row for an OpenCode model and leaves an unrelated model alone", () => {
    const mistral = ProviderDriverKind.make("mistral");
    const opencode = ProviderDriverKind.make("opencode");
    const apiWindow = {
      id: "api",
      kind: "monthly" as const,
      label: "API allowance",
      usedPercent: 10,
      modelIds: ["mistral/codestral-2508"],
      remainingAmount: 27,
      allowanceAmount: 30,
      currency: "USD",
      spendPool: "api" as const,
    };
    const vibeWindow = {
      id: "vibe",
      kind: "monthly" as const,
      label: "Vibe allowance",
      usedPercent: 0,
      spendPool: "vibe" as const,
    };
    const mistralProvider = {
      ...claudeInstance({ checkedAt, windows: [vibeWindow, apiWindow] }),
      instanceId: ProviderInstanceId.make("mistral"),
      driver: mistral,
    };
    const openCode = {
      ...claudeInstance(unsupported),
      instanceId: ProviderInstanceId.make("opencode"),
      driver: opencode,
      usageLimits: undefined,
    };
    expect(
      resolveThreadDetailsLimits(
        openCode.instanceId,
        "mistral/codestral-2508",
        [openCode, mistralProvider],
        [],
        now,
      ),
    ).toEqual({
      kind: "instance",
      limits: { checkedAt, windows: [apiWindow] },
    });
    expect(
      resolveThreadDetailsLimits(
        openCode.instanceId,
        "openai/gpt-5",
        [openCode, mistralProvider],
        [],
        now,
      ),
    ).toBeNull();
  });
});

describe("resolveThreadHttpQuotas", () => {
  it("shows only the quota accounts bound to the thread's provider instance", () => {
    const window = { id: "monthly", kind: "monthly", label: "Monthly", usedPercent: 35 } as const;
    const source: UsageLimitSourceSnapshot = {
      id: UsageLimitSourceId.make("quota"),
      kind: "http",
      label: "Quota server",
      checkedAt,
      accounts: [],
      quotaAccounts: [
        { id: "bound", label: "Work plan", providerInstanceId: instanceId, windows: [window] },
        { id: "unbound", label: "Unbound", windows: [window] },
        {
          id: "other",
          label: "Other plan",
          providerInstanceId: ProviderInstanceId.make("other"),
          windows: [window],
        },
      ],
    };
    expect(
      resolveThreadHttpQuotas(instanceId, [source]).map((quota) => quota.accountLabel),
    ).toEqual(["Work plan"]);
    expect(resolveThreadHttpQuotas(null, [source])).toEqual([]);
  });
});
