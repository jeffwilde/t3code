import { describe, expect, it } from "vite-plus/test";

import { keepEntriesWhole } from "./keepEntriesWhole";

describe("the update row's version list", () => {
  it("wraps only between entries", () => {
    const text = keepEntriesWhole("Codex 0.174.0 · OpenCode 2.4.5 · Grok Build 1.0.104");
    expect(text.split(" · ")).toEqual(["Codex 0.174.0", "OpenCode 2.4.5", "Grok Build 1.0.104"]);
    expect(text.replaceAll(" ", " ")).toBe("Codex 0.174.0 · OpenCode 2.4.5 · Grok Build 1.0.104");
  });
});
