import { assert, describe, it } from "@effect/vitest";

import {
  claudePlanApiCredit,
  codexPlanApiCredit,
  includedApiWindow,
  sumCostPage,
} from "./includedApiSpend.ts";

describe("API credit a plan bundles", () => {
  // rc13: "$500.00 a month included" came from guessing an amount from the plan name. Only
  // whether a plan includes API credit is read; the amount comes from real spend.
  it("reads ChatGPT Pro tiers and Business, and none for Plus or Enterprise, with no amount", () => {
    assert.deepStrictEqual(codexPlanApiCredit("ChatGPT Pro 100 Subscription"), { included: true });
    assert.deepStrictEqual(codexPlanApiCredit("ChatGPT Pro 200 Subscription"), { included: true });
    assert.deepStrictEqual(codexPlanApiCredit("ChatGPT Pro 500 Subscription"), { included: true });
    assert.deepStrictEqual(codexPlanApiCredit("ChatGPT Business Subscription"), { included: true });
    assert.isFalse(codexPlanApiCredit("ChatGPT Plus Subscription").included);
    assert.isFalse(codexPlanApiCredit("ChatGPT Enterprise Subscription").included);
    assert.isFalse(codexPlanApiCredit("OpenAI API Key").included);
  });

  it("reads Claude Max, Ultra and Team, and none for Pro or Enterprise", () => {
    assert.deepStrictEqual(claudePlanApiCredit("Claude Max Subscription"), { included: true });
    assert.deepStrictEqual(claudePlanApiCredit("Claude Ultra Subscription"), { included: true });
    assert.deepStrictEqual(claudePlanApiCredit("Claude Team Subscription"), { included: true });
    assert.isFalse(claudePlanApiCredit("Claude Pro Subscription").included);
    assert.isFalse(claudePlanApiCredit("Claude Enterprise Subscription").included);
  });
});

describe("the API credit line", () => {
  const now = new Date("2026-12-04T10:00:00.000Z");

  it("sums OpenAI dollars and Anthropic cents", () => {
    assert.equal(
      sumCostPage({
        data: [{ results: [{ amount: { value: 1.25 } }, { amount: { value: 0.75 } }] }],
      }),
      2,
    );
    assert.equal(sumCostPage({ data: [{ results: [{ amount: "250.5" }] }] }), 2.505);
  });

  it("shows what is left of a known monthly credit, renewing next month", () => {
    assert.deepStrictEqual(includedApiWindow({ monthlyUsd: 100, spentUsd: 25.5, now }), {
      id: "included-api",
      routeId: "included-api",
      kind: "monthly",
      label: "API credits",
      resetsAt: "2027-01-01T00:00:00.000Z",
      currency: "USD",
      allowanceAmount: 100,
      usedPercent: 25.5,
      meter: "amount",
      remainingAmount: 74.5,
    });
  });

  it("shows only spend where the plan pools credit per seat", () => {
    const window = includedApiWindow({ monthlyUsd: undefined, spentUsd: 12, now });
    assert.equal(window?.remainingAmount, "$12.00 spent this month");
    assert.equal(window?.usedPercent, 0);
  });

  it("names the credit without a figure when no admin key reads spend", () => {
    const window = includedApiWindow({ monthlyUsd: 200, spentUsd: undefined, now });
    assert.equal(window?.meter, "unreported");
    assert.equal(window?.allowanceAmount, 200);
    assert.isUndefined(includedApiWindow({ monthlyUsd: undefined, spentUsd: undefined, now }));
  });
});
