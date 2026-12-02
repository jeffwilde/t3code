import { knownProviderFailureMessage } from "@t3tools/provider-core/server/failure";
import { describe, expect, it } from "@effect/vitest";
import * as EffectAcpErrors from "effect-acp/errors";

import {
  MistralApiAllowanceSessionError,
  genericHarnessProviderConfig,
  mistralHarnessBinding,
  openCodeProviderConfig,
  spendPoolForTurn,
} from "../testing.ts";

const binding = mistralHarnessBinding([
  { id: "codestral-2508", name: "codestral-2508" },
  { id: "devstral-small", name: "Devstral Small" },
]);

describe("Mistral API harness binding", () => {
  it("selects the API allowance in OpenCode and in a similar harness", () => {
    expect(openCodeProviderConfig(binding)).toEqual({
      provider: {
        mistral: {
          npm: "@ai-sdk/mistral",
          options: {
            baseURL: "https://api.mistral.ai/v1",
            apiKey: "{env:MISTRAL_API_KEY}",
          },
          models: {
            "codestral-2508": { name: "codestral-2508" },
            "devstral-small": { name: "Devstral Small" },
          },
        },
      },
    });
    expect(genericHarnessProviderConfig(binding)).toEqual({
      id: "mistral",
      baseURL: binding.baseURL,
      apiKey: binding.apiKey,
      models: ["codestral-2508", "devstral-small"],
      spendPool: "api",
    });
    expect(genericHarnessProviderConfig(binding).spendPool).toBe(binding.spendPool);
  });

  it("lets a harness point the same binding at another API base URL", () => {
    const custom = mistralHarnessBinding([{ id: "codestral-2508", name: "codestral-2508" }], {
      baseURL: "http://127.0.0.1:9/v1",
      apiKey: "{env:MISTRAL_API_KEY_FIXTURE}",
    });
    expect(openCodeProviderConfig(custom).provider.mistral.options).toEqual({
      baseURL: "http://127.0.0.1:9/v1",
      apiKey: "{env:MISTRAL_API_KEY_FIXTURE}",
    });
    expect(genericHarnessProviderConfig(custom)).toMatchObject({
      baseURL: "http://127.0.0.1:9/v1",
      apiKey: "{env:MISTRAL_API_KEY_FIXTURE}",
      spendPool: "api",
    });
  });

  it("spends the API allowance for a harness model and the Vibe allowance for vibe-acp", () => {
    expect(
      spendPoolForTurn({
        connection: "harness",
        modelId: "mistral/codestral-2508",
        binding,
      }),
    ).toBe("api");
    expect(
      spendPoolForTurn({
        connection: "vibe-acp",
        modelId: "mistral/codestral-2508",
        binding,
      }),
    ).toBe("vibe");
    expect(
      spendPoolForTurn({
        connection: "harness",
        modelId: "openai/gpt-5",
        binding,
      }),
    ).toBe("vibe");
  });

  it("refuses a native turn on the API allowance before a process starts", () => {
    const failure = new EffectAcpErrors.AcpSpawnError({
      command: "vibe-acp",
      cause: new MistralApiAllowanceSessionError(),
    });
    expect(knownProviderFailureMessage(failure)).toContain("API allowance");
    expect(knownProviderFailureMessage(failure)).toContain("OpenCode");
  });
});
