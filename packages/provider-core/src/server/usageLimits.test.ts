import { describe, expect, it } from "vite-plus/test";

import {
  applyUsageLimitsUpdate,
  makeUsageLimits,
  resolveUsageLimitsAfterProbe,
} from "./usageLimits.ts";

const checkedAt = "2026-09-03T12:00:00.000Z";
const session = {
  id: "five_hour",
  kind: "session",
  label: "Session",
  usedPercent: 40,
  windowDurationMins: 300,
  resetsAt: "2026-09-03T14:00:00.000Z",
} as const;
const weekly = {
  id: "seven_day",
  kind: "weekly",
  label: "Weekly",
  usedPercent: 20,
  windowDurationMins: 10_080,
} as const;
const published = { checkedAt, windows: [session, weekly] };

describe("applyUsageLimitsUpdate", () => {
  it("returns the published object itself when no window moved", () => {
    const next = applyUsageLimitsUpdate({
      previous: published,
      checkedAt: "2026-09-03T12:00:05.000Z",
      update: {
        windows: [
          { ...weekly },
          { id: "five_hour", kind: "session", label: "Session", usedPercent: 40 },
        ],
      },
    });
    expect(next).toBe(published);
    const scoped = { checkedAt, windows: [{ ...weekly, modelIds: ["opencode/a"] }] };
    const providerScoped = { checkedAt, windows: [{ ...weekly, providerIds: ["opencode"] }] };
    expect(
      applyUsageLimitsUpdate({
        previous: providerScoped,
        checkedAt,
        update: { windows: [{ ...weekly, providerIds: ["console-custom"] }] },
      })?.windows[0]?.providerIds,
    ).toEqual(["console-custom"]);
    expect(
      applyUsageLimitsUpdate({
        previous: scoped,
        checkedAt,
        update: { windows: [{ ...weekly, modelIds: ["opencode/a"] }] },
      }),
    ).toBe(scoped);
    expect(
      applyUsageLimitsUpdate({
        previous: scoped,
        checkedAt,
        update: { windows: [{ ...weekly, modelIds: ["opencode/b"] }] },
      })?.windows[0]?.modelIds,
    ).toEqual(["opencode/b"]);
  });

  it("upserts by id and keeps the reset a percent-only update omits", () => {
    const next = applyUsageLimitsUpdate({
      previous: published,
      checkedAt: "2026-09-03T12:00:05.000Z",
      update: {
        windows: [{ id: "five_hour", kind: "session", label: "Session", usedPercent: 55 }],
      },
    });
    expect(next).not.toBe(published);
    expect(next).toEqual({
      checkedAt: "2026-09-03T12:00:05.000Z",
      windows: [{ ...session, usedPercent: 55 }, weekly],
    });
  });

  it("keeps a reported remaining amount when a later percent-only update omits it", () => {
    const allowance = {
      ...weekly,
      remainingAmount: 21,
      allowanceAmount: 30,
      currency: "USD",
      spendPool: "api" as const,
    };
    const next = applyUsageLimitsUpdate({
      previous: { checkedAt, windows: [allowance] },
      checkedAt,
      update: { windows: [{ ...weekly, usedPercent: 40 }] },
    });
    expect(next?.windows[0]).toMatchObject({
      usedPercent: 40,
      remainingAmount: 21,
      allowanceAmount: 30,
      currency: "USD",
      spendPool: "api",
    });
  });

  it("leaves an unsupported account and an empty update alone", () => {
    const unsupported = { checkedAt, windows: [], unavailable: { reason: "unsupported" as const } };
    expect(
      applyUsageLimitsUpdate({ previous: unsupported, checkedAt, update: { windows: [session] } }),
    ).toBe(unsupported);
    expect(
      applyUsageLimitsUpdate({ previous: published, checkedAt, update: { windows: [] } }),
    ).toBe(published);
  });

  it("marks a first sparse update as unavailable", () => {
    expect(
      applyUsageLimitsUpdate({ previous: undefined, checkedAt, update: { windows: [weekly] } }),
    ).toEqual({ checkedAt, windows: [weekly], unavailable: { reason: "probeFailed" } });
  });

  it("publishes a change to an included API amount or meter", () => {
    const included = {
      id: "included-api",
      kind: "monthly" as const,
      label: "Included API",
      usedPercent: 0,
      meter: "amount" as const,
      remainingAmount: "62500.00",
    };
    const previous = { checkedAt, windows: [included] };
    expect(applyUsageLimitsUpdate({ previous, checkedAt, update: { windows: [included] } })).toBe(
      previous,
    );
    expect(
      applyUsageLimitsUpdate({
        previous,
        checkedAt,
        update: { windows: [{ ...included, remainingAmount: "1" }] },
      })?.windows[0]?.remainingAmount,
    ).toBe("1");
    expect(
      applyUsageLimitsUpdate({
        previous,
        checkedAt,
        update: {
          windows: [
            {
              id: included.id,
              kind: included.kind,
              label: included.label,
              usedPercent: 0,
              meter: "unlimited",
            },
          ],
        },
      })?.windows[0],
    ).toEqual({
      id: "included-api",
      kind: "monthly",
      label: "Included API",
      usedPercent: 0,
      meter: "unlimited",
    });
  });

  it("preserves reset credits and a $0 cap when a streamed window update changes usage", () => {
    const resetCredits = { availableCount: 2, nextExpiresAt: "2026-10-01T00:00:00.000Z" };
    const next = applyUsageLimitsUpdate({
      previous: { ...published, resetCredits, zeroSpendCap: true },
      checkedAt: "2026-09-03T12:00:05.000Z",
      update: { windows: [{ ...session, usedPercent: 55 }] },
    });

    expect(next).toEqual({
      checkedAt: "2026-09-03T12:00:05.000Z",
      windows: [{ ...session, usedPercent: 55 }, weekly],
      resetCredits,
      zeroSpendCap: true,
    });
  });

  it("keeps the routes and a window's route through a sparse update", () => {
    const routes = [
      {
        id: "api",
        kind: "payg" as const,
        label: "API",
        windowIds: [weekly.id],
        setup: { state: "ready" as const },
        credentialScope: "per-host" as const,
        selectable: true,
      },
    ];
    const next = applyUsageLimitsUpdate({
      previous: { checkedAt, windows: [{ ...weekly, routeId: "api" }], routes },
      checkedAt,
      update: { windows: [{ ...weekly, usedPercent: 40 }] },
    });
    expect(next?.routes).toBe(routes);
    expect(next?.windows[0]).toMatchObject({ usedPercent: 40, routeId: "api", spendPool: "api" });
  });

  it("derives a missing Mistral spend pool from the route for older clients", () => {
    const windows = makeUsageLimits({
      checkedAt,
      windows: [
        { ...weekly, id: "api", routeId: "api" },
        { ...weekly, id: "vibe", routeId: "vibe", spendPool: "api" },
        { ...weekly, id: "plan", routeId: "plan" },
      ],
    }).windows;
    expect(Object.fromEntries(windows.map((window) => [window.id, window.spendPool]))).toEqual({
      api: "api",
      vibe: "api",
      plan: undefined,
    });
    expect(windows.find((window) => window.id === "plan")).not.toHaveProperty("spendPool");
    expect(
      applyUsageLimitsUpdate({
        previous: undefined,
        checkedAt,
        update: { windows: [{ ...session, routeId: "vibe" }] },
      })?.windows[0]?.spendPool,
    ).toBe("vibe");
  });
});

describe("resolveUsageLimitsAfterProbe", () => {
  it("uses read order for windows while taking metadata from the successful probe", () => {
    const live = {
      checkedAt: "2026-09-03T12:00:05.000Z",
      windows: [
        { ...session, usedPercent: 95 },
        { ...weekly, usedPercent: 70 },
      ],
      resetCredits: { availableCount: 2 },
      externalUsage: { label: "Old dashboard", url: "https://example.com/old" },
    };
    const probed = {
      ...published,
      windows: [{ ...session, usedPercent: 0 }],
      resetCredits: { availableCount: 1 },
      externalUsage: { label: "Usage dashboard", url: "https://example.com/usage" },
    };

    expect(resolveUsageLimitsAfterProbe({ published: live, probed })).toEqual({
      ...probed,
      checkedAt: live.checkedAt,
      windows: live.windows,
    });

    const sameTime = { ...probed, checkedAt: live.checkedAt };
    const newer = { ...probed, checkedAt: "2026-09-03T12:00:06.000Z" };
    expect(resolveUsageLimitsAfterProbe({ published: live, probed: sameTime })).toEqual(sameTime);
    expect(resolveUsageLimitsAfterProbe({ published: live, probed: newer })).toEqual(newer);
  });

  it("keeps the last good windows through a failed probe but not an unsupported one", () => {
    const failed = { checkedAt, windows: [], unavailable: { reason: "probeFailed" as const } };
    const unsupported = { checkedAt, windows: [], unavailable: { reason: "unsupported" as const } };
    expect(resolveUsageLimitsAfterProbe({ published, probed: failed })).toBe(published);
    expect(resolveUsageLimitsAfterProbe({ published, probed: unsupported })).toBe(unsupported);
    expect(resolveUsageLimitsAfterProbe({ published: undefined, probed: failed })).toBe(failed);
  });
});
