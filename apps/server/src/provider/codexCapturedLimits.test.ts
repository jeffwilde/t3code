// @effect-diagnostics nodeBuiltinImport:off - the captured answer is read as plain JSON.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import { describe, expect, it } from "vite-plus/test";

import { codexRateLimitsToLimits } from "./codexUsageLimits.ts";

const RAW = NodePath.join(import.meta.dirname, "testFixtures/codex-rate-limits-2026-12-09.json");

// The 2026-12-09 capture: primary is a 7-day window and secondary is null, so there is no
// session window. The account id is not in this copy.
describe("Codex usage from the 2026-12-09 captured answer", () => {
  it("reports Weekly and Credits and leaves the session window off", () => {
    const raw = JSON.parse(NodeFS.readFileSync(RAW, "utf8"));
    const limits = codexRateLimitsToLimits({
      snapshot: raw.rateLimits,
      resetCredits: raw.rateLimitResetCredits,
      checkedAt: "2026-12-09T21:42:56.000Z",
    });
    expect(limits.windows.map((window) => window.label)).not.toContain("Session");
    expect(limits.windows.find((window) => window.kind === "session")).toBeUndefined();
    expect(limits.windows.find((window) => window.id === "primary")).toMatchObject({
      kind: "weekly",
      label: "Weekly",
      usedPercent: 100,
      resetsAt: "2026-12-12T23:04:07.000Z",
    });
    const credits = limits.windows.find((window) => window.id === "codex-credits");
    expect(credits?.currency).toBeUndefined();
    expect(credits?.remainingAmount).toMatch(/^[0-9]+(?:\.[0-9]+)? credits$/);
    const count = Number(String(credits?.remainingAmount).replace(/ credits$/, ""));
    expect(Math.abs(count - 212182) / 212182).toBeLessThan(0.01);
    expect(JSON.stringify(limits)).not.toMatch(/\$|USD/);
    expect(limits.resetCredits?.availableCount).toBe(1);
    expect(limits.resetCredits?.expiresAt).toContain("2026-12-26T05:50:42.000Z");
  });
});
