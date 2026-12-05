import { describe, expect, it } from "vite-plus/test";

import { withOpenCodeAgentModels } from "./agentModels.ts";

describe("OpenCode agent models", () => {
  it("runs each chosen agent on its model, keeping the rest of its config", () => {
    const env = withOpenCodeAgentModels(
      {
        OPENCODE_CONFIG_CONTENT: JSON.stringify({
          theme: "x",
          agent: { general: { temperature: 0.2 }, build: { model: "openai/gpt-5" } },
        }),
      },
      { general: "anthropic/claude-sonnet-4-5", explore: "openai/gpt-5-mini" },
    );
    expect(JSON.parse(env.OPENCODE_CONFIG_CONTENT!)).toEqual({
      theme: "x",
      agent: {
        general: { temperature: 0.2, model: "anthropic/claude-sonnet-4-5" },
        build: { model: "openai/gpt-5" },
        explore: { model: "openai/gpt-5-mini" },
      },
    });
  });

  it("leaves the environment alone without a choice", () => {
    const env = { OPENCODE_CONFIG_CONTENT: "{}" };
    expect(withOpenCodeAgentModels(env, {})).toBe(env);
  });
});
