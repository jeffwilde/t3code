import * as DateTime from "effect/DateTime";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts";
import { exhaustedUsageWindow } from "@t3tools/shared/usageLimits";
import * as CodexErrors from "effect-codex-app-server/errors";
import { describe, expect, it } from "vite-plus/test";

import {
  codexMessageResetAt,
  codexRateLimitsFailureMessage,
  codexRateLimitsToLimits,
  codexRateLimitsToUpdate,
  type CodexRateLimitSnapshot,
  codexTimeZone,
  mergeCodexRateLimits,
} from "./codexUsageLimits.ts";

const checkedAt = "2026-07-18T10:00:00.000Z";

describe("codexRateLimitsToLimits", () => {
  it("shows an Enterprise monthly credit allowance in reads and notifications without a duration", () => {
    const snapshot = {
      limitId: "codex",
      planType: "enterprise_cbp_usage_based",
      primary: null,
      secondary: null,
      individualLimit: { remainingPercent: 99, resetsAt: 1_784_500_000 },
    };
    const windows = [
      {
        id: "individual",
        kind: "monthly",
        label: "Monthly credit limit",
        usedPercent: 1,
        resetsAt: "2026-07-19T22:26:40.000Z",
      },
    ];

    expect(
      withoutRoutes(
        codexRateLimitsToLimits({
          checkedAt,
          snapshot: { limitId: "spark" },
          rateLimitsByLimitId: { codex: snapshot },
        }),
      ),
    ).toEqual({ checkedAt, windows });
    expect(withoutRoutes(codexRateLimitsToUpdate(snapshot))).toEqual({ windows });
  });

  it("keeps a seat-based workspace with a zero credit cap usable while its plan windows have room", () => {
    const usageLimits = codexRateLimitsToLimits({
      checkedAt,
      snapshot: {
        limitId: "codex",
        planType: "team",
        rateLimitReachedType: null,
        primary: { usedPercent: 0, resetsAt: 1_784_000_000, windowDurationMins: 300 },
        secondary: { usedPercent: 14, resetsAt: 1_784_500_000, windowDurationMins: 10080 },
        individualLimit: { remainingPercent: 0, resetsAt: 1_796_083_200 },
      },
    });
    expect(
      exhaustedUsageWindow(
        {
          instanceId: ProviderInstanceId.make("codex"),
          driver: ProviderDriverKind.make("codex"),
          enabled: true,
          installed: true,
          version: null,
          status: "ready",
          auth: { status: "authenticated" },
          checkedAt,
          models: [],
          slashCommands: [],
          skills: [],
          usageLimits,
        },
        Date.parse(checkedAt),
        "gpt-6.1-sol",
      ),
    ).toBeUndefined();
  });

  it("maps primary and secondary onto the session and weekly windows", () => {
    expect(
      withoutRoutes(
        codexRateLimitsToLimits({
          checkedAt,
          snapshot: {
            planType: "plus",
            primary: { usedPercent: 12, resetsAt: 1_784_000_000, windowDurationMins: 300 },
            secondary: { usedPercent: 47, resetsAt: 1_784_500_000, windowDurationMins: 10080 },
          },
        }),
      ),
    ).toEqual({
      checkedAt,
      windows: [
        {
          id: "primary",
          kind: "session",
          label: "Session",
          usedPercent: 12,
          windowDurationMins: 300,
          resetsAt: "2026-07-14T03:33:20.000Z",
        },
        {
          id: "secondary",
          kind: "weekly",
          label: "Weekly",
          usedPercent: 47,
          windowDurationMins: 10080,
          resetsAt: "2026-07-19T22:26:40.000Z",
        },
      ],
    });
  });

  it("treats a lone duration-less primary as monthly on Free and Go", () => {
    expect(
      withoutRoutes(
        codexRateLimitsToLimits({
          checkedAt,
          snapshot: { planType: "free", primary: { usedPercent: 80, resetsAt: null } },
        }).windows,
      ),
    ).toEqual([
      {
        id: "primary",
        kind: "monthly",
        label: "Monthly",
        usedPercent: 80,
        windowDurationMins: 43_200,
      },
    ]);
  });

  it("selects the main Codex allowance and leaves Spark out", () => {
    const spark = {
      limitId: "codex_bengalfox",
      individualLimit: { remainingPercent: 99, resetsAt: 1_784_500_000 },
      primary: { usedPercent: 0, windowDurationMins: 300 },
      secondary: { usedPercent: 90, windowDurationMins: 10080 },
    };
    expect(
      withoutRoutes(
        codexRateLimitsToLimits({
          checkedAt,
          snapshot: spark,
          rateLimitsByLimitId: {
            codex_bengalfox: spark,
            codex: { secondary: { usedPercent: 42, windowDurationMins: 10080 } },
          },
        }).windows,
      ),
    ).toEqual([
      {
        id: "secondary",
        kind: "weekly",
        label: "Weekly",
        usedPercent: 42,
        windowDurationMins: 10080,
      },
    ]);
  });

  it.each([undefined, null, {}])(
    "supports legacy reads with no bucket map: %j",
    (rateLimitsByLimitId) => {
      const snapshot = { primary: { usedPercent: 12, windowDurationMins: 300 } };
      expect(codexRateLimitsToLimits({ checkedAt, snapshot, rateLimitsByLimitId })).toEqual(
        codexRateLimitsToLimits({ checkedAt, snapshot }),
      );
    },
  );
});

describe("codexRateLimitsToUpdate", () => {
  it("does not republish cached windows over a newer account probe", () => {
    const cached = {
      primary: { usedPercent: 0, resetsAt: 1_784_000_000, windowDurationMins: 300 },
      secondary: { usedPercent: 20, resetsAt: 1_784_500_000, windowDurationMins: 10080 },
    };
    expect(codexRateLimitsToUpdate(cached)?.windows).toHaveLength(2);
    expect(codexRateLimitsToUpdate(structuredClone(cached), cached)).toBeUndefined();

    const changed = { ...cached, secondary: { ...cached.secondary, usedPercent: 21 } };
    expect(
      withoutRoutes(codexRateLimitsToUpdate(changed, cached)?.windows.map((window) => window.id)),
    ).toEqual(["secondary"]);
    expect(codexRateLimitsToUpdate({ primary: cached.primary }, cached)).toBeUndefined();
    expect(
      codexRateLimitsToUpdate({ primary: { ...cached.primary, resetsAt: 1_784_001_000 } }, cached)
        ?.windows,
    ).toHaveLength(1);
    expect(
      codexRateLimitsToUpdate({ primary: { ...cached.primary, usedPercent: 76 } }, cached)
        ?.windows[0]?.usedPercent,
    ).toBe(76);
  });

  it("carries only the windows the notification names", () => {
    expect(
      withoutRoutes(
        codexRateLimitsToUpdate({
          secondary: { usedPercent: 51, windowDurationMins: 10080 },
        }),
      ),
    ).toEqual({
      windows: [
        {
          id: "secondary",
          kind: "weekly",
          label: "Weekly",
          usedPercent: 51,
          windowDurationMins: 10080,
        },
      ],
    });
    expect(codexRateLimitsToUpdate({ planType: "plus" })).toBeUndefined();
  });

  it("ignores Spark notifications so they cannot overwrite the main allowance", () => {
    expect(
      codexRateLimitsToUpdate({
        limitId: "codex_bengalfox",
        individualLimit: { remainingPercent: 99, resetsAt: 1_784_500_000 },
        primary: { usedPercent: 0, windowDurationMins: 300 },
        secondary: { usedPercent: 90, windowDurationMins: 10080 },
      }),
    ).toBeUndefined();
    expect(
      withoutRoutes(
        codexRateLimitsToUpdate({
          limitId: "codex",
          secondary: { usedPercent: 42, windowDurationMins: 10080 },
        })?.windows,
      ),
    ).toEqual([
      {
        id: "secondary",
        kind: "weekly",
        label: "Weekly",
        usedPercent: 42,
        windowDurationMins: 10080,
      },
    ]);
  });
});

describe("codexRateLimitsFailureMessage", () => {
  it("keeps the JSON-RPC code and nothing else from a request failure", () => {
    expect(
      codexRateLimitsFailureMessage(
        new CodexErrors.CodexAppServerRequestError({
          code: -32603,
          errorMessage:
            "failed to fetch codex rate limits: GET https://chatgpt.com/backend-api/wham/usage failed: 401 Unauthorized",
        }),
      ),
    ).toBe("Codex could not read usage (JSON-RPC -32603).");
  });
});

describe("mergeCodexRateLimits", () => {
  it("updates monthly credit usage, retains it when omitted, and clears an explicit null", () => {
    const snapshot = {
      limitId: "codex",
      primary: { usedPercent: 12 },
      individualLimit: { remainingPercent: 99, resetsAt: 1_784_500_000 },
    };
    const individualLimit = { remainingPercent: 75, resetsAt: 1_787_000_000 };
    const changed = mergeCodexRateLimits(snapshot, { individualLimit });
    expect(withoutRoutes(changed)).toEqual({ ...snapshot, individualLimit });
    expect(withoutRoutes(codexRateLimitsToUpdate(changed!))).toEqual({
      windows: [
        {
          id: "primary",
          kind: "session",
          label: "Session",
          usedPercent: 12,
          windowDurationMins: 300,
        },
        {
          id: "individual",
          kind: "monthly",
          label: "Monthly credit limit",
          usedPercent: 25,
          resetsAt: "2026-08-17T20:53:20.000Z",
        },
      ],
    });

    const retained = mergeCodexRateLimits(changed, { primary: null });
    expect(withoutRoutes(retained)).toEqual({ ...snapshot, primary: null, individualLimit });
    const cleared = mergeCodexRateLimits(retained, { individualLimit: null });
    expect(withoutRoutes(cleared)).toEqual({ ...snapshot, primary: null, individualLimit: null });
    expect(
      withoutRoutes(codexRateLimitsToLimits({ checkedAt, snapshot: cleared! }).windows),
    ).toEqual([]);
  });

  it("ignores a model-specific snapshot so it cannot replace the main allowance", () => {
    const main = {
      limitId: "codex",
      primary: { usedPercent: 100, resetsAt: 1_800_000_000, windowDurationMins: 300 },
    };
    expect(
      mergeCodexRateLimits(main, {
        limitId: "spark",
        individualLimit: { remainingPercent: 99, resetsAt: 1_784_500_000 },
        primary: { usedPercent: 3, resetsAt: 1_800_000_000, windowDurationMins: 300 },
      }),
    ).toBe(main);
  });
});

import { codexUsageLimitResetAt } from "./codexUsageLimits.ts";

/** Routes have their own tests below; these compare windows and caps as before routes existed. */
function withoutRoutes(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(withoutRoutes);
  if (value === null || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value)
      .filter(([key]) => key !== "routes" && key !== "routeId")
      .map(([key, entry]) => [key, withoutRoutes(entry)]),
  );
}

describe("codexUsageLimitResetAt", () => {
  it("waits for every exhausted window and never invents an unknown reset", () => {
    expect(
      codexUsageLimitResetAt({
        primary: { usedPercent: 100, resetsAt: 2000000000 },
        secondary: { usedPercent: 100, resetsAt: 2000100000 },
      }),
    ).toBe("2033-05-19T07:20:00.000Z");
    expect(codexUsageLimitResetAt({ primary: { usedPercent: 100 } })).toBeNull();
    expect(
      codexUsageLimitResetAt({ primary: { usedPercent: 50, resetsAt: 2000000000 } }),
    ).toBeNull();
    const planOnly = { primary: { usedPercent: 100, resetsAt: 2000000000 } };
    expect(
      codexUsageLimitResetAt({
        ...planOnly,
        credits: { balance: "0.00", hasCredits: true },
      }),
    ).toBe(codexUsageLimitResetAt(planOnly));
    expect(codexUsageLimitResetAt({ credits: { balance: "0.00", hasCredits: true } })).toBeNull();
  });
});

// ChatGPT's Codex credits keep Codex running past the plan windows. OpenAI says they are not API
// credits, so they are a line of the plan route; the API credit route is the instance's own.
describe("Codex credits", () => {
  // Dollars of API usage the plan includes, spent at API rates and never reset.
  const included = {
    id: "codex-credits",
    kind: "other" as const,
    label: "API usage included with plan",
  };

  it("keeps a reported credit balance beside the monthly cap and the plan windows", () => {
    expect(
      withoutRoutes(
        codexRateLimitsToLimits({
          checkedAt,
          snapshot: {
            planType: "plus",
            primary: { usedPercent: 12, resetsAt: 1_784_000_000, windowDurationMins: 300 },
            secondary: { usedPercent: 47, resetsAt: 1_784_500_000, windowDurationMins: 10080 },
            individualLimit: {
              remaining_percent: 99,
              reset_at: 1_784_500_000,
              remaining: "963.20",
            },
            credits: { balance: "62500.00", has_credits: true, unlimited: false },
          },
        }).windows,
      ),
    ).toEqual([
      expect.objectContaining({ id: "primary", kind: "session", usedPercent: 12 }),
      expect.objectContaining({ id: "secondary", kind: "weekly", usedPercent: 47 }),
      expect.objectContaining({
        id: "individual",
        label: "Monthly credit limit",
        usedPercent: 1,
        remainingAmount: "963.20",
      }),
      {
        ...included,
        usedPercent: 0,
        meter: "amount",
        remainingAmount: 62500,
        currency: "USD",
      },
    ]);
    const cap = codexRateLimitsToLimits({
      checkedAt,
      snapshot: {
        individualLimit: { remainingPercent: 99, remaining: "963.20", resetsAt: 1_784_500_000 },
        credits: { balance: 62500, hasCredits: true },
      },
    }).windows;
    expect(cap.find((window) => window.id === "individual")?.meter).toBeUndefined();
    expect(cap.find((window) => window.id === "codex-credits")).toMatchObject({
      remainingAmount: 62500,
      currency: "USD",
      meter: "amount",
      usedPercent: 0,
    });
  });

  it("reads unlimited, absent, and spent balances without inventing an amount or a limit", () => {
    const row = (credits: {
      balance?: string | number | null;
      hasCredits?: boolean;
      has_credits?: boolean;
      unlimited?: boolean;
    }) =>
      codexRateLimitsToLimits({
        checkedAt,
        snapshot: { primary: { usedPercent: 12, windowDurationMins: 300 }, credits },
      }).windows.find((window) => window.id === "codex-credits");

    expect(withoutRoutes(row({ unlimited: true, balance: null, hasCredits: true }))).toEqual({
      ...included,
      usedPercent: 0,
      meter: "unlimited",
    });
    expect(row({ hasCredits: true, balance: null })).toBeUndefined();
    expect(row({ has_credits: false, balance: null })).toBeUndefined();
    // A spent balance is not a spent plan: the plan windows say when the plan runs out.
    expect(withoutRoutes(row({ balance: "0.00", hasCredits: true }))).toEqual({
      ...included,
      usedPercent: 0,
      meter: "amount",
      remainingAmount: 0,
      currency: "USD",
    });
    expect(
      withoutRoutes(
        codexRateLimitsToLimits({
          checkedAt,
          snapshot: { primary: { usedPercent: 12, windowDurationMins: 300 }, credits: null },
        }).windows.map((window) => window.id),
      ),
    ).toEqual(["primary"]);
  });

  it("copies credits from the outer snapshot only when the Codex bucket omits them", () => {
    const credits = { balance: "62500.00", hasCredits: true };
    const primary = { usedPercent: 1, windowDurationMins: 300 };
    expect(
      codexRateLimitsToLimits({
        checkedAt,
        snapshot: { credits },
        rateLimitsByLimitId: { codex: { primary } },
      }).windows.find((window) => window.id === "codex-credits")?.remainingAmount,
    ).toBe(62500);
    expect(
      withoutRoutes(
        codexRateLimitsToLimits({
          checkedAt,
          snapshot: { credits },
          rateLimitsByLimitId: { codex: { primary, credits: null } },
        }).windows.map((window) => window.id),
      ),
    ).toEqual(["primary"]);
  });

  it("retains credits across a partial notification and clears an explicit null", () => {
    const previous = {
      limitId: "codex",
      primary: { usedPercent: 12, windowDurationMins: 300 },
      credits: { balance: "62500.00", hasCredits: true as const },
    };
    const retained = mergeCodexRateLimits(previous, {
      primary: { usedPercent: 13, windowDurationMins: 300 },
    });
    expect(withoutRoutes(retained?.credits)).toEqual(previous.credits);
    expect(
      withoutRoutes(codexRateLimitsToUpdate(retained!)?.windows.map((window) => window.id)),
    ).toEqual(["primary", "codex-credits"]);
    expect(mergeCodexRateLimits(retained, { credits: null })?.credits).toBeNull();
    expect(
      withoutRoutes(
        codexRateLimitsToUpdate(
          { ...previous, credits: { balance: "1", hasCredits: true } },
          previous,
        )?.windows,
      ),
    ).toEqual([
      {
        ...included,
        usedPercent: 0,
        meter: "amount",
        remainingAmount: 1,
        currency: "USD",
      },
    ]);
  });
});

describe("codexMessageResetAt", () => {
  const dhaka = DateTime.zoneMakeNamedUnsafe("Asia/Dhaka");
  const at = (iso: string) => DateTime.makeUnsafe(iso);
  const failedAt = at("2026-11-07T03:00:00Z"); // 09:00 in Dhaka

  // Codex prints local time without seconds, so the parsed reset is the minute after.
  it("reads Codex's same-day and dated reset text in Codex's zone", () => {
    expect(
      codexMessageResetAt("You’ve hit your usage limit. Try again at 3:37 PM.", failedAt, dhaka),
    ).toBe("2026-11-07T09:38:00.000Z");
    expect(
      codexMessageResetAt("Upgrade, or try again at Dec 1st, 2026 12:05 AM.", failedAt, dhaka),
    ).toBe("2026-11-30T18:06:00.000Z");
    expect(codexMessageResetAt("Try again at 12:30 PM.", failedAt, dhaka)).toBe(
      "2026-11-07T06:31:00.000Z",
    );
  });

  it("dates today's form by when Codex failed, across local midnight", () => {
    expect(codexMessageResetAt("Try again at 11:59 PM.", at("2026-11-07T17:59:59Z"), dhaka)).toBe(
      "2026-11-07T18:00:00.000Z",
    );
  });

  it("takes the later instant of a repeated DST hour", () => {
    // 1:30 AM occurs twice in New York on Nov 1st, 2026: 05:30Z (EDT) and 06:30Z (EST).
    const newYork = DateTime.zoneMakeNamedUnsafe("America/New_York");
    for (const iso of ["2026-11-01T05:15:00Z", "2026-11-01T06:15:00Z"]) {
      expect(codexMessageResetAt("Try again at 1:30 AM.", at(iso), newYork)).toBe(
        "2026-11-01T06:31:00.000Z",
      );
    }
  });

  it("leaves the reset unknown without reset text or once it has passed", () => {
    expect(
      codexMessageResetAt("You’ve hit your usage limit. Try again later.", failedAt, dhaka),
    ).toBeNull();
    expect(
      codexMessageResetAt(
        "exceeded retry limit, last status: 429 Too Many Requests",
        failedAt,
        dhaka,
      ),
    ).toBeNull();
    expect(codexMessageResetAt("Try again at 8:15 AM.", failedAt, dhaka)).toBeNull();
  });
});

describe("codexTimeZone", () => {
  it("uses Codex's TZ and falls back to the server's zone", () => {
    const local = DateTime.zoneToString(DateTime.zoneMakeLocal());
    expect(DateTime.zoneToString(codexTimeZone({ TZ: ":Asia/Dhaka" }))).toBe("Asia/Dhaka");
    expect(DateTime.zoneToString(codexTimeZone({ TZ: "not/a-zone" }))).toBe(local);
    expect(DateTime.zoneToString(codexTimeZone({}))).toBe(local);
  });
});

describe("burn routes", () => {
  const snapshot: CodexRateLimitSnapshot = {
    primary: { usedPercent: 12, windowDurationMins: 300 },
    secondary: { usedPercent: 47, windowDurationMins: 10080 },
    individualLimit: { remainingPercent: 99 },
    credits: { balance: "62500.00" },
  };

  it("puts plan windows and the monthly cap on the plan, and the included balance on its own route", () => {
    const limits = codexRateLimitsToLimits({ checkedAt, snapshot });
    expect(limits.windows.map((window) => [window.id, window.routeId])).toEqual([
      ["primary", "plan"],
      ["secondary", "plan"],
      ["individual", "plan"],
      ["codex-credits", "plan-api-usage"],
    ]);
    expect(limits.routes).toEqual([
      {
        id: "plan",
        kind: "plan",
        label: "Plan",
        windowIds: ["primary", "secondary", "individual"],
        setup: { state: "ready" },
        credentialScope: "per-host",
        selectable: false,
      },
      {
        id: "plan-api-usage",
        kind: "included-api",
        label: "API usage included with plan",
        windowIds: ["codex-credits"],
        setup: { state: "ready" },
        credentialScope: "per-host",
        selectable: false,
      },
    ]);
  });

  it("offers no API credit route until the instance reports one", () => {
    const { credits: _credits, ...planOnly } = snapshot;
    expect(
      codexRateLimitsToLimits({ checkedAt, snapshot: planOnly }).routes?.map((route) => route.id),
    ).toEqual(["plan"]);
    const needsKey = codexRateLimitsToLimits({
      checkedAt,
      snapshot: planOnly,
      routes: {
        plan: { setup: { state: "ready" }, selectable: true, credentialScope: "fleet-brokered" },
        includedApi: {
          setup: { state: "needs-setup", methodId: "openai-api-key" },
          selectable: false,
          credentialScope: "fleet-replicable",
        },
      },
    }).routes;
    expect(needsKey?.map((route) => [route.id, route.setup, route.selectable])).toEqual([
      ["plan", { state: "ready" }, true],
      ["included-api", { state: "needs-setup", methodId: "openai-api-key" }, false],
    ]);
  });

  it("names the route of every window a notification carries", () => {
    expect(codexRateLimitsToUpdate(snapshot)?.windows.map((window) => window.routeId)).toEqual([
      "plan",
      "plan",
      "plan",
      "plan-api-usage",
    ]);
  });
});
