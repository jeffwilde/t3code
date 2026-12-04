import { describe, expect, it } from "vite-plus/test";

import { routeInUseText, routeName } from "./routeWording";

function gt(strings: TemplateStringsArray, ...values: Array<Record<string, string>>): string {
  return strings.reduce(
    (out, part, index) =>
      out + part + (index < values.length ? Object.values(values[index]!)[0] : ""),
    "",
  );
}
const say = gt as never;

describe("plan allowance or API credit", () => {
  it.each([
    ["claudeAgent", "plan", "Claude plan allowance", "Uses your Claude plan allowance"],
    ["codex", "plan", "ChatGPT plan allowance", "Uses your ChatGPT plan allowance"],
    ["mistral", "vibe", "Vibe plan allowance", "Uses your Vibe plan allowance"],
    ["claudeAgent", "included-api", "API credit", "Uses API credit"],
    ["codex", "included-api", "API credit", "Uses API credit"],
    ["mistral", "api", "API credit", "Uses API credit"],
  ])("%s %s reads %s", (driver, id, name, inUse) => {
    const route = { id, label: "host's own words" };
    expect(routeName(driver, route, say)).toBe(name);
    expect(routeInUseText(driver, route, say)).toBe(inUse);
  });

  it("keeps the host's name for any other way to pay", () => {
    expect(routeName("codex", { id: "cliproxy", label: "Via OpenCode" }, say)).toBe("Via OpenCode");
  });
});
