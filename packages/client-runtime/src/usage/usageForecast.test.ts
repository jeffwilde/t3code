import { describe, expect, it } from "vite-plus/test";

import { usageForecast } from "./usageForecast.ts";

const HOUR = 3_600_000;
const NOW = Date.parse("2026-12-05T12:00:00.000Z");
const week = (usedPercent: number, hoursToReset: number) =>
  usageForecast({
    usedPercent,
    resetsAt: NOW + hoursToReset * HOUR,
    windowMins: 7 * 24 * 60,
    now: NOW,
  });

describe("usage forecast", () => {
  it("runs out before the reset when the rate spends it sooner", () => {
    // 80% in 48h: the last 20% lasts 12h, 108h before the reset.
    expect(week(80, 120)).toEqual({ kind: "runs-out", inMs: 12 * HOUR, beforeResetMs: 108 * HOUR });
  });

  it("lasts until the reset at a slow rate", () => {
    expect(week(10, 120)).toEqual({ kind: "lasts" });
    expect(week(0, 120)).toEqual({ kind: "lasts" });
  });

  it("says used up once the limit is spent", () => {
    expect(week(100, 120)).toEqual({ kind: "used-up" });
  });

  it("says nothing in the first 6 hours of a window", () => {
    expect(week(50, 168 - 5)).toBeNull();
    // A 5-hour window never has 6 hours behind it.
    expect(
      usageForecast({ usedPercent: 90, resetsAt: NOW + HOUR, windowMins: 300, now: NOW }),
    ).toBeNull();
  });

  it("says nothing without a reset time or window length", () => {
    expect(usageForecast({ usedPercent: 50, resetsAt: null, windowMins: 60, now: NOW })).toBeNull();
    expect(
      usageForecast({ usedPercent: 50, resetsAt: NOW + HOUR, windowMins: undefined, now: NOW }),
    ).toBeNull();
  });
});
