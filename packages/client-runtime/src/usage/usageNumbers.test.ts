import { describe, expect, it } from "vite-plus/test";

import {
  formatCredits,
  formatDollars,
  formatDuration,
  formatPercentLeft,
  parseAmount,
  formatTokenCount,
} from "./usageNumbers.ts";

describe("Usage numbers", () => {
  it("writes ChatGPT top-up credits whole, rounded down, with separators", () => {
    // The balance Codex 0.172.0 reported on mack: account/rateLimits/read, credits.balance.
    expect(formatCredits("191920.1341132500", "en-US")).toBe("191,920");
    expect(formatCredits("191920.1341132500 credits", "en-US")).toBe("191,920");
    expect(formatCredits(999.99, "en-US")).toBe("999");
    expect(formatCredits("", "en-US")).toBeUndefined();
    expect(parseAmount("1,234.5 credits")).toBe(1234.5);
  });

  it("writes dollars with a plain $ and exactly two decimals", () => {
    expect(formatDollars(412.5, "en-US")).toBe("$412.50");
    expect(formatDollars(500, "en-US")).toBe("$500.00");
    expect(formatDollars(12345.678, "en-US")).toBe("$12,345.68");
    expect(formatDollars(12.4, "en-US")).not.toContain("US$");
  });

  it("writes percentages whole and rounded down, with <1% for a sliver", () => {
    expect(formatPercentLeft(31.9)).toBe("31%");
    expect(formatPercentLeft(0.4)).toBe("<1%");
    expect(formatPercentLeft(0)).toBe("0%");
    expect(formatPercentLeft(-3)).toBe("0%");
    expect(formatPercentLeft(100)).toBe("100%");
  });

  it("writes durations with their two largest units", () => {
    const minute = 60_000;
    expect(formatDuration((5 * 24 * 60 + 4 * 60 + 30) * minute)).toBe("5d 4h");
    expect(formatDuration((3 * 60 + 12) * minute + 40_000)).toBe("3h 12m");
    expect(formatDuration(12 * minute)).toBe("12m");
    expect(formatDuration(2 * 24 * 60 * minute + 5 * minute)).toBe("2d");
    expect(formatDuration(20_000)).toBe("<1m");
  });
});

describe("token counts", () => {
  it("reads 4.2M, 860K and 12B, with no trailing zero", () => {
    expect(formatTokenCount(4_200_000)).toBe("4.2M");
    expect(formatTokenCount(4_000_000)).toBe("4M");
    expect(formatTokenCount(860_400)).toBe("860K");
    expect(formatTokenCount(999_960)).toBe("1M");
    expect(formatTokenCount(12_000_000_000)).toBe("12B");
    expect(formatTokenCount(512)).toBe("512");
  });
});
