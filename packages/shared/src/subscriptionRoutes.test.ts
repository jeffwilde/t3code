import { ProviderDriverKind } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { routeCoverage, routeKeyMethodId, routeMeter } from "./subscriptionRoutes.ts";

describe("route lines", () => {
  it("reads what is left of the API credits as plain facts", () => {
    expect(
      routeMeter([
        {
          id: "included-api",
          kind: "monthly",
          label: "API credits",
          usedPercent: 25,
          meter: "amount",
          remainingAmount: 75,
          allowanceAmount: 100,
          currency: "USD",
        },
      ]),
    ).toEqual({ kind: "left", left: 75, of: 100, currency: "USD" });
    expect(
      routeMeter([
        {
          id: "included-api",
          kind: "monthly",
          label: "API credits",
          usedPercent: 0,
          meter: "unreported",
          allowanceAmount: 200,
          currency: "USD",
        },
      ]),
    ).toEqual({ kind: "allowance", of: 200, currency: "USD" });
    expect(
      routeMeter([{ id: "weekly", kind: "weekly", label: "Weekly", usedPercent: 40.4 }]),
    ).toEqual({ kind: "percent-left", percent: 60 });
    expect(routeMeter([])).toBeUndefined();
  });

  it("names the key method of an API credit route, also once it is set up", () => {
    const ready = { kind: "included-api" as const, setup: { state: "ready" as const } };
    expect(routeKeyMethodId(ProviderDriverKind.make("codex"), ready)).toBe("included-api-key");
    expect(routeKeyMethodId(ProviderDriverKind.make("claudeAgent"), ready)).toBe(
      "included-api-key",
    );
    expect(routeKeyMethodId(ProviderDriverKind.make("mistral"), ready)).toBe("studio-api-key");
    // Codex's included API usage comes with the ChatGPT plan: no key to set or change.
    expect(
      routeKeyMethodId(ProviderDriverKind.make("codex"), { ...ready, id: "plan-api-usage" }),
    ).toBeUndefined();
    expect(
      routeKeyMethodId(ProviderDriverKind.make("codex"), {
        kind: "plan",
        setup: { state: "ready" },
      }),
    ).toBeUndefined();
  });
});

describe("route coverage", () => {
  const host = (label: string, state: "ready" | "needs-setup") => ({
    environmentId: label as never,
    label,
    instanceId: "claudeAgent" as never,
    setup: { state },
    selectable: state === "ready",
  });
  it("is everywhere only once every host has the key", () => {
    expect(
      routeCoverage({
        setup: { state: "ready" },
        selectable: true,
        hosts: [host("apex", "ready"), host("p1", "needs-setup")],
      }),
    ).toEqual({ ready: ["apex"], missing: ["p1"], everywhere: false });
    expect(
      routeCoverage({
        setup: { state: "ready" },
        selectable: true,
        hosts: [host("apex", "ready"), host("p1", "ready")],
      }).everywhere,
    ).toBe(true);
  });
});
