import { describe, expect, it } from "vite-plus/test";

import {
  creditExpiry,
  creditsCount,
  limitAgentLabel,
  limitResetsSummary,
  sortLimitPools,
  windowResetCredits,
} from "./limits.ts";

describe("Limits", () => {
  it("names each agent and keeps the fixed order", () => {
    expect(limitAgentLabel("grok")).toBe("Grok Build");
    expect(
      sortLimitPools(
        ["pi", "grok", "opencode", "codex", "mistral", "claudeAgent"].map((driver) => ({
          driver,
        })) as never,
      ).map((pool: { driver: string }) => pool.driver),
    ).toEqual(["claudeAgent", "codex", "grok", "mistral", "opencode", "pi"]);
  });

  it("counts Codex credits as whole credits, never dollars", () => {
    expect(creditsCount({ remainingAmount: "191920.1341132500 credits" })).toBe(191920);
    expect(creditsCount({ remainingAmount: 62500 })).toBe(62500);
    expect(creditsCount(undefined)).toBeUndefined();
  });

  it("sums banked resets and finds the soonest expiry", () => {
    expect(
      limitResetsSummary([
        {
          availableCount: 2,
          expiresAt: ["2026-12-26T05:50:42.000Z", "2026-12-12T22:18:56.000Z"],
        },
        undefined,
      ]),
    ).toEqual({ count: 2, expiresAt: Date.parse("2026-12-12T22:18:56.000Z") });
    expect(limitResetsSummary([{ availableCount: 0 }])).toBeUndefined();
  });

  it("keeps banked resets off the API credit line and gives it its own expiry", () => {
    const account = { limits: { resetCredits: { availableCount: 1 } } };
    expect(windowResetCredits(account, { id: "primary", routeId: "plan" })).toEqual({
      availableCount: 1,
    });
    expect(windowResetCredits(account, { id: "included-api", routeId: "included-api" })).toBe(
      undefined,
    );
    const member = (id: string, resetsAt: string) =>
      ({
        window: { id, routeId: id === "included-api" ? "included-api" : "plan", resetsAt },
      }) as never;
    expect(
      creditExpiry({
        members: [member("included-api", "2026-12-30T00:00:00.000Z")],
      }),
    ).toBe(Date.parse("2026-12-30T00:00:00.000Z"));
    expect(
      creditExpiry({ members: [member("primary", "2026-12-12T00:00:00.000Z")] }),
    ).toBeUndefined();
  });
});
