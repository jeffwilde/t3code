import { assert, describe, it } from "@effect/vitest";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import {
  openAiCreditWindow,
  parseOpenAiBillingCapture,
  utcDayStart,
  type OpenAiCreditAnchor,
} from "./openAiCredit.ts";

const fixture = (name: string) =>
  NodeFS.readFileSync(NodePath.join(import.meta.dirname, "testFixtures", name), "utf8");

const capture = {
  overview: fixture("openai-billing-overview.txt"),
  grants: fixture("openai-credit-grants.txt"),
  readAt: "2026-12-11T03:42:00.000Z",
};

const anchorOf = (spendMark = 0): OpenAiCreditAnchor => {
  const parsed = parseOpenAiBillingCapture(capture);
  assert.isTrue(parsed.ok);
  if (!parsed.ok) throw new Error(parsed.reason);
  return { ...parsed.anchor, spendMark };
};

describe("OpenAI API credit capture", () => {
  it("reads the Robo organization's balance, grant and expiry from the captured pages", () => {
    const anchor = anchorOf();
    assert.equal(anchor.organization, "Robo");
    assert.equal(anchor.label, "API credit balance");
    assert.equal(anchor.remaining, 500);
    assert.equal(anchor.limit, 500);
    assert.equal(anchor.expiresAt, "2026-12-30T00:00:00.000Z");
    assert.equal(anchor.periodStart, "2026-11-30T00:00:00.000Z");
  });

  it("refuses a page of another organization or without a balance", () => {
    const other = parseOpenAiBillingCapture({
      ...capture,
      overview: capture.overview.replace('organization "Robo"', 'organization "Someone Else"'),
    });
    assert.isFalse(other.ok);
    const none = parseOpenAiBillingCapture({
      ...capture,
      overview: 'organization "Robo"\nNothing',
    });
    assert.isFalse(none.ok);
  });

  it("refuses a balance larger than the grants it lists", () => {
    const result = parseOpenAiBillingCapture({
      ...capture,
      overview: capture.overview.replace("$500.00\nAuto-reload", "$900.00\nAuto-reload"),
    });
    assert.isFalse(result.ok);
  });

  it("starts the cost report at midnight UTC of the reading", () => {
    assert.equal(utcDayStart("2026-12-11T03:42:00.000Z").toISOString(), "2026-12-11T00:00:00.000Z");
  });
});

describe("OpenAI API credit line", () => {
  it("is $500.00 of $500.00 right after the reading, renewing at the grant's expiry", () => {
    const window = openAiCreditWindow({ anchor: anchorOf(), spentSinceDayStart: 0 });
    assert.equal(window.remainingAmount, 500);
    assert.equal(window.allowanceAmount, 500);
    assert.equal(window.usedPercent, 0);
    assert.equal(window.currency, "USD");
    assert.equal(window.meter, "amount");
    assert.equal(window.resetsAt, "2026-12-30T00:00:00.000Z");
    assert.equal(window.windowDurationMins, 30 * 24 * 60);
  });

  it("subtracts only what was spent after the reading", () => {
    // $1.25 had been spent earlier that UTC day, $2.00 by now: $0.75 since the reading.
    const window = openAiCreditWindow({ anchor: anchorOf(1.25), spentSinceDayStart: 2 });
    assert.equal(window.remainingAmount, 499.25);
    assert.equal(window.usedPercent, 0.15);
  });

  it("shows the reading as it stands when spend cannot be read, and never goes below zero", () => {
    assert.equal(
      openAiCreditWindow({ anchor: anchorOf(), spentSinceDayStart: undefined }).remainingAmount,
      500,
    );
    const empty = openAiCreditWindow({ anchor: anchorOf(), spentSinceDayStart: 900 });
    assert.equal(empty.remainingAmount, 0);
    assert.equal(empty.usedPercent, 100);
  });
});
