import { expect, it } from "vite-plus/test";

import { compactResumeTarget, safeResumePath } from "./workspace-resume";

it("keeps an in-app path, including home, and drops a path that leaves the app", () => {
  expect(safeResumePath("/settings/agents/claudeAgent")).toBe("/settings/agents/claudeAgent");
  expect(safeResumePath("/home")).toBe("/home");
  expect(safeResumePath("/threads/env/mcp%3A7b5c")).toBe("/threads/env/mcp%3A7b5c");
  expect(safeResumePath("/settings/../secrets")).toBeUndefined();
  expect(safeResumePath("//example.com")).toBeUndefined();
  expect(safeResumePath("https://example.com/settings")).toBeUndefined();
  expect(safeResumePath("/settings agents")).toBeUndefined();
});

it("reopens the page a phone left, and opens the list from home", () => {
  expect(compactResumeTarget("/settings/provider-accounts")).toBe("/settings/provider-accounts");
  expect(compactResumeTarget("/home")).toBeNull();
  expect(compactResumeTarget("/")).toBeNull();
  expect(compactResumeTarget(undefined)).toBeNull();
  expect(compactResumeTarget("/settings/../secrets")).toBeNull();
});
