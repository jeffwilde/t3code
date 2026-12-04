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
    [
      "claudeAgent",
      "plan",
      "Claude plan allowance",
      "Every host uses your Claude plan allowance. Tap API credit to switch.",
    ],
    [
      "codex",
      "plan",
      "ChatGPT plan allowance",
      "Every host uses your ChatGPT plan allowance. Tap API credit to switch.",
    ],
    [
      "mistral",
      "vibe",
      "Mistral Vibe plan allowance",
      "Every host uses your Mistral Vibe plan allowance. Tap API credit to switch.",
    ],
    [
      "claudeAgent",
      "included-api",
      "API credit included with plan",
      "Every host uses API credit. Tap Claude plan allowance to switch.",
    ],
    [
      "codex",
      "included-api",
      "API credit included with plan",
      "Every host uses API credit. Tap ChatGPT plan allowance to switch.",
    ],
    [
      "mistral",
      "api",
      "API credit",
      "Every host uses API credit. Tap Mistral Vibe plan allowance to switch.",
    ],
  ])("%s %s reads %s", (driver, id, name, inUse) => {
    const route = { id, label: "host's own words" };
    expect(routeName(driver, route, say)).toBe(name);
    expect(routeInUseText(driver, route, say)).toBe(inUse);
  });

  it("keeps the host's name for any other way to pay", () => {
    expect(routeName("codex", { id: "cliproxy", label: "Via OpenCode" }, say)).toBe("Via OpenCode");
  });
});
