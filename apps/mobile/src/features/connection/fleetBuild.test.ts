import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { isFleetBuild } from "./fleetBuild";

describe("fleet build flag", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("is off in a bundle built without the fleet flag", () => {
    expect(isFleetBuild()).toBe(false);
  });

  it("is on only when the bundle carries the flag as true", () => {
    vi.stubGlobal("__T3CODE_FLEET_PRIVATE__", true);
    expect(isFleetBuild()).toBe(true);
    vi.stubGlobal("__T3CODE_FLEET_PRIVATE__", false);
    expect(isFleetBuild()).toBe(false);
  });
});
