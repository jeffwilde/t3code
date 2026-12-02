import { MISTRAL_API_BASE_URL, MISTRAL_API_KEY_ENV } from "./billing.ts";

export interface MistralApiModel {
  readonly id: string;
  readonly name: string;
}

/** One configuration point for every harness that spends the API allowance. */
export interface MistralHarnessBinding {
  readonly providerId: "mistral";
  readonly npm: "@ai-sdk/mistral";
  readonly baseURL: string;
  readonly apiKey: "{env:MISTRAL_API_KEY}";
  readonly models: readonly MistralApiModel[];
  readonly spendPool: "api";
}

export function mistralHarnessBinding(models: readonly MistralApiModel[]): MistralHarnessBinding {
  return {
    providerId: "mistral",
    npm: "@ai-sdk/mistral",
    baseURL: MISTRAL_API_BASE_URL,
    apiKey: `{env:${MISTRAL_API_KEY_ENV}}`,
    models,
    spendPool: "api",
  };
}

/** OpenCode provider entry. Model ids in a thread are `mistral/<id>`. */
export function openCodeProviderConfig(binding: MistralHarnessBinding) {
  return {
    provider: {
      mistral: {
        npm: binding.npm,
        options: {
          baseURL: binding.baseURL,
          apiKey: binding.apiKey,
        },
        models: Object.fromEntries(binding.models.map((model) => [model.id, { name: model.name }])),
      },
    },
  };
}

/** A similar harness reads the same binding, including the API spend pool. */
export function genericHarnessProviderConfig(binding: MistralHarnessBinding) {
  return {
    id: binding.providerId,
    baseURL: binding.baseURL,
    apiKey: binding.apiKey,
    models: binding.models.map((model) => model.id),
    spendPool: binding.spendPool,
  };
}

export function spendPoolForTurn(input: {
  readonly connection: "vibe-acp" | "harness";
  readonly modelId: string;
  readonly binding: MistralHarnessBinding;
}): "vibe" | "api" {
  if (input.connection === "vibe-acp") return "vibe";
  const modelId = input.modelId.startsWith("mistral/")
    ? input.modelId.slice("mistral/".length)
    : input.modelId;
  return input.binding.models.some((model) => model.id === modelId)
    ? input.binding.spendPool
    : "vibe";
}
