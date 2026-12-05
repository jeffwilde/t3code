import { describe, expect, it } from "vite-plus/test";

import { hostsHeaderText } from "./hostsHeader.ts";

describe("the Hosts header", () => {
  it("names the agent and the fleet's version", () => {
    expect(hostsHeaderText("Codex", "0.172.0", [])).toBe("Hosts · Codex 0.172.0");
    expect(hostsHeaderText("Codex", undefined, [])).toBe("Hosts");
  });

  it("adds the newer version when one is available", () => {
    expect(hostsHeaderText("Codex", "0.172.0", ["0.173.0", "0.174.0"])).toBe(
      "Hosts · Codex 0.172.0 · 0.174.0 available",
    );
    expect(hostsHeaderText("Codex", "0.174.0", ["0.174.0"])).toBe("Hosts · Codex 0.174.0");
  });
});
