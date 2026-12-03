import { afterAll, describe, expect, it, vi } from "vite-plus/test";

// The fleet flag is a build define read once at module load, so it is set before any import.
vi.hoisted(() => vi.stubGlobal("__T3CODE_FLEET_PRIVATE__", true));
afterAll(() => vi.unstubAllGlobals());

import { brand } from "./brandCopy";

describe("fleet copy", () => {
  it("speaks of hosts where the app's own machine was meant", () => {
    expect(brand("Not installed on this machine.")).toBe("Not installed on this host.");
    expect(brand("Codex (Local)")).toBe("Codex");
    expect(brand("Open T3 Code settings")).toBe("Open RoboCode settings");
    expect(brand("Local branches and worktrees are not changed.")).toBe(
      "Local branches and worktrees are not changed.",
    );
  });
});
