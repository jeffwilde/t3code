// @effect-diagnostics nodeBuiltinImport:off - the golden files are read and written as plain JSON.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import { describe, expect, it } from "vite-plus/test";

import { codexRateLimitsToLimits } from "./codexUsageLimits.ts";

const fixtures = NodePath.join(import.meta.dirname, "../../../../packages/shared/src/fixtures");
const RAW = NodePath.join(fixtures, "codex-rate-limits-apex-2026-12-05.json");
const GOLDEN = NodePath.join(fixtures, "codex-usage-limits-apex-2026-12-05.golden.json");

// apex's raw `account/rateLimits/read` (2026-12-05): `credits.balance` is Codex credits, which
// extend usage beyond the plan limits; the two full resets refill the weekly limit. Phone and web
// tests read the golden limits this produces.
describe("Codex usage from apex's real answer", () => {
  it("is the golden usage the apps render", () => {
    const raw = JSON.parse(NodeFS.readFileSync(RAW, "utf8"));
    const limits = codexRateLimitsToLimits({
      snapshot: raw.rateLimits,
      resetCredits: raw.rateLimitResetCredits,
      checkedAt: "2026-12-05T12:00:00.000Z",
    });
    if (process.env.UPDATE_GOLDEN === "1")
      NodeFS.writeFileSync(GOLDEN, `${JSON.stringify(limits, null, 2)}\n`);
    expect(limits).toEqual(JSON.parse(NodeFS.readFileSync(GOLDEN, "utf8")));
    const included = limits.windows.find((window) => window.id === "codex-credits");
    expect(included).toMatchObject({
      label: "Credits",
      remainingAmount: "191920.1341132500 credits",
      meter: "amount",
    });
    expect(included?.currency).toBeUndefined();
    expect(included?.resetsAt).toBeUndefined();
    expect(limits.resetCredits?.availableCount).toBe(2);
    expect(limits.resetCredits?.expiresAt).toHaveLength(2);
    expect(limits.routes?.map((route) => [route.id, route.setup.state])).toEqual([
      ["plan", "ready"],
    ]);
  });
});
