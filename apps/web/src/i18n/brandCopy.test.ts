import { afterAll, describe, expect, it, vi } from "vite-plus/test";

// The fleet flag is a build define read once at module load, so it is set before any import.
vi.hoisted(() => vi.stubGlobal("__T3CODE_FLEET_PRIVATE__", true));
afterAll(() => vi.unstubAllGlobals());

import { brand } from "./brandCopy";
import english from "./translations/en.json";

const OUT_OF_APP = [
  /npx/i,
  /npm i\b/,
  /\bbrew\b/,
  /auth login/,
  /codex login/,
  /systemctl/,
  /t3 service/,
  /t3 pair/,
  /in a terminal/i,
  /the tool that installed it/i,
];

function* strings(value: unknown): Generator<string> {
  if (typeof value === "string") yield value;
  else if (Array.isArray(value)) for (const item of value) yield* strings(item);
  else if (value !== null && typeof value === "object")
    for (const item of Object.values(value)) yield* strings(item);
}

describe("fleet copy", () => {
  it("leaves no step outside the app in the English catalog as a fleet build shows it", () => {
    const offending = [...strings(english)]
      .map(brand)
      .filter((text) => OUT_OF_APP.some((pattern) => pattern.test(text)));
    expect(offending).toEqual([]);
  });

  it("speaks of hosts where the app's own machine was meant, and drops the triage fallback", () => {
    expect(brand("Not installed on this machine.")).toBe("Not installed on this host.");
    expect(brand("Codex (Local)")).toBe("Codex");
    expect(brand("Copy the link. From Sharing & access there, or t3 pair")).toBe(
      "Copy the link. From Sharing & access there",
    );
    expect(
      brand("The host did not answer. Run npx t3 triage in a terminal on that machine instead."),
    ).toBe("The host did not answer.");
    expect(brand("Open T3 Code settings")).toBe("Open RoboCode settings");
    expect(brand("Local branches and worktrees are not changed.")).toBe(
      "Local branches and worktrees are not changed.",
    );
  });
});
