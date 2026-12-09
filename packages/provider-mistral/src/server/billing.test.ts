import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { ServerProviderUsageWindow } from "@t3tools/contracts";
import { describe, expect, it } from "@effect/vitest";
import * as Schema from "effect/Schema";
import { paceOf } from "@t3tools/shared/usageLimits";

import {
  mistralBudgetsToWindows,
  mistralModelsFromCatalog,
  mistralSubscriptionSummary,
} from "../testing.ts";

const decodeWindow = Schema.decodeUnknownSync(ServerProviderUsageWindow);

/**
 * Captured from GET /v1/billing/budget on 1 Dec 2026. The body has no remaining
 * field. The top-level numbers repeat api_budget and are not a third meter.
 */
const CAPTURED_BUDGET = {
  vibe_budget: {
    usage_percentage: 0,
    initial_budget: 300,
    currency: "USD",
    reset_at: "2027-01-01T00:00:00Z",
    payg_enabled: false,
  },
  api_budget: {
    usage_percentage: 0,
    initial_budget: 30,
    currency: "USD",
    reset_at: "2027-01-01T00:00:00Z",
    payg_enabled: false,
  },
  usage_percentage: 0,
  initial_budget: 30,
  currency: "USD",
  reset_at: "2027-01-01T00:00:00Z",
};

const CAPTURED_SUBSCRIPTION = {
  plan_name: "INDIVIDUAL",
  payg_enabled: false,
  vibe_payg_enabled: false,
  enterprise: false,
};

describe("Mistral budgets", () => {
  it("reports the captured Vibe and API allowances and derives the remaining amount", () => {
    const windows = mistralBudgetsToWindows(CAPTURED_BUDGET, {
      apiModelIds: ["mistral/codestral-2508"],
    });
    expect(windows.map((window) => window.id).sort()).toEqual(["api", "vibe"]);
    expect(windows.find((window) => window.id === "vibe")).toMatchObject({
      kind: "monthly",
      label: "Included Vibe usage",
      usedPercent: 0,
      allowanceAmount: 300,
      remainingAmount: 300,
      currency: "USD",
      spendPool: "vibe",
      resetsAt: "2027-01-01T00:00:00.000Z",
    });
    expect(windows.find((window) => window.id === "api")).toMatchObject({
      label: "Included API usage",
      allowanceAmount: 30,
      remainingAmount: 30,
      spendPool: "api",
      modelIds: ["mistral/codestral-2508"],
    });
    expect(windows.find((window) => window.id === "vibe")?.modelIds).toBeUndefined();
  });

  it("prefers a remaining field when the body actually has one", () => {
    const windows = mistralBudgetsToWindows({
      api_budget: {
        usage_percentage: 10,
        initial_budget: 30,
        remaining: 12,
        currency: "USD",
      },
    });
    expect(windows).toEqual([
      expect.objectContaining({ id: "api", remainingAmount: 12, usedPercent: 10 }),
    ]);
  });

  it("omits a budget the body leaves out", () => {
    const windows = mistralBudgetsToWindows({ vibe_budget: CAPTURED_BUDGET.vibe_budget });
    expect(windows.map((window) => window.id)).toEqual(["vibe"]);
  });

  it("adds a budget-shaped sibling and ignores a pay-as-you-go flag", () => {
    const windows = mistralBudgetsToWindows({
      payg_enabled: true,
      overage_cap: { usage_percentage: 40, initial_budget: 10, currency: "USD" },
    });
    expect(windows).toEqual([
      expect.objectContaining({
        id: "overage_cap",
        label: "overage cap",
        usedPercent: 40,
        allowanceAmount: 10,
        remainingAmount: 6,
      }),
    ]);
    expect(windows[0]?.spendPool).toBeUndefined();
  });

  it("still decodes a percent-only window", () => {
    expect(
      decodeWindow({
        id: "five_hour",
        kind: "session",
        label: "Session",
        usedPercent: 40,
      }),
    ).toEqual({
      id: "five_hour",
      kind: "session",
      label: "Session",
      usedPercent: 40,
    });
    expect(
      decodeWindow({
        id: "api",
        kind: "monthly",
        label: "API allowance",
        usedPercent: 0,
        remainingAmount: 30,
        allowanceAmount: 30,
        currency: "USD",
        spendPool: "api",
      }).remainingAmount,
    ).toBe(30);
  });

  it("keeps the subscription plan name and does not invent a balance from pay-as-you-go flags", () => {
    expect(mistralSubscriptionSummary(CAPTURED_SUBSCRIPTION)).toEqual({
      planName: "INDIVIDUAL",
      paygEnabled: false,
      vibePaygEnabled: false,
    });
    expect(mistralBudgetsToWindows(CAPTURED_SUBSCRIPTION)).toEqual([]);
  });

  it("keeps each recorded pool's own limit, used amount, reset, duration, and label", () => {
    const recorded = JSON.parse(
      readFileSync(
        join(dirname(fileURLToPath(import.meta.url)), "testFixtures/mistral-billing-budget.json"),
        "utf8",
      ),
    ) as {
      vibe_budget: { usage_percentage: number; initial_budget: number };
      api_budget: { usage_percentage: number; initial_budget: number };
    };
    const windows = mistralBudgetsToWindows(recorded);
    expect(windows.map((window) => window.id).sort()).toEqual(["api", "vibe"]);
    const vibe = windows.find((window) => window.id === "vibe");
    const api = windows.find((window) => window.id === "api");
    expect(vibe).toMatchObject({
      label: "Included Vibe usage",
      allowanceAmount: 300,
      usedPercent: recorded.vibe_budget.usage_percentage,
      currency: "USD",
      resetsAt: "2027-01-01T00:00:00.000Z",
      windowDurationMins: 44_640,
      spendPool: "vibe",
    });
    expect(vibe?.providerIds).toBeUndefined();
    expect(api).toMatchObject({
      label: "Included API usage",
      allowanceAmount: 30,
      usedPercent: recorded.api_budget.usage_percentage,
      currency: "USD",
      resetsAt: "2027-01-01T00:00:00.000Z",
      windowDurationMins: 44_640,
      spendPool: "api",
      providerIds: ["mistral"],
    });
    const usedDollars = (window: { allowanceAmount?: number; remainingAmount?: number }) =>
      Math.round(((window.allowanceAmount ?? 0) - (Number(window.remainingAmount) || 0)) * 100) /
      100;
    expect(usedDollars(vibe ?? {})).toBe(7.84);
    expect(usedDollars(api ?? {})).toBe(0);
    const swapped = mistralBudgetsToWindows({
      ...recorded,
      vibe_budget: recorded.api_budget,
      api_budget: recorded.vibe_budget,
    });
    expect(swapped.find((window) => window.id === "vibe")).toMatchObject({
      label: "Included Vibe usage",
      allowanceAmount: 30,
      usedPercent: recorded.api_budget.usage_percentage,
    });
    expect(swapped.find((window) => window.id === "api")).toMatchObject({
      label: "Included API usage",
      allowanceAmount: 300,
      usedPercent: recorded.vibe_budget.usage_percentage,
      providerIds: ["mistral"],
    });
    const capturedAt = Date.parse("2026-12-09T21:43:30.000Z");
    expect(paceOf(vibe!, capturedAt)).not.toBeNull();
    expect(paceOf(api!, capturedAt)).not.toBeNull();
  });

  it("keeps chat models and drops alias rows", () => {
    const models = mistralModelsFromCatalog({
      data: [
        {
          id: "codestral-2508",
          name: "codestral-2508",
          capabilities: { completion_chat: true },
          deprecation: null,
        },
        {
          id: "codestral-latest",
          name: "codestral-2508",
          capabilities: { completion_chat: true },
        },
        {
          id: "mistral-embed",
          name: "mistral-embed",
          capabilities: { completion_chat: false },
        },
      ],
    });
    expect(models.map((model) => model.slug)).toEqual(["codestral-2508"]);
  });
});
