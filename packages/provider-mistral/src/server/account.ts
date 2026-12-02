import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Schema from "effect/Schema";

import { MISTRAL_BUDGET_URL, MISTRAL_MODELS_URL, MISTRAL_SUBSCRIPTION_URL } from "./billing.ts";

export class MistralAccountHttpError extends Schema.TaggedError<
  MistralAccountHttpError,
  { readonly brand: unique symbol }
>()("MistralAccountHttpError", { status: Schema.Number }) {
  override get message(): string {
    return `Mistral account endpoint returned HTTP ${this.status}.`;
  }
}

const readJson = Effect.fn("readMistralAccount.readJson")(function* (url: string, apiKey: string) {
  const client = yield* HttpClient.HttpClient;
  const load = (mode: "header" | "bearer") =>
    client.execute(
      HttpClientRequest.get(url).pipe(
        mode === "bearer"
          ? HttpClientRequest.bearerToken(apiKey)
          : HttpClientRequest.setHeader("x-api-key", apiKey),
      ),
    );
  let response = yield* load("header");
  if (response.status === 401) {
    yield* response.text.pipe(Effect.ignore);
    response = yield* load("bearer");
  }
  if (response.status < 200 || response.status >= 300) {
    yield* response.text.pipe(Effect.ignore);
    return yield* new MistralAccountHttpError({ status: response.status });
  }
  return yield* HttpClientResponse.schemaBodyJson(Schema.Unknown)(response);
});

export interface MistralAccountBodies {
  readonly budget: unknown;
  readonly subscription: unknown;
  readonly models: unknown;
}

/** Budget is required. Subscription and the model catalog may be missing. */
export const readMistralAccount = Effect.fn("readMistralAccount")(function* (apiKey: string) {
  const budget = yield* readJson(MISTRAL_BUDGET_URL, apiKey);
  const subscription = yield* readJson(MISTRAL_SUBSCRIPTION_URL, apiKey).pipe(
    Effect.orElseSucceed(() => undefined),
  );
  const models = yield* readJson(MISTRAL_MODELS_URL, apiKey).pipe(
    Effect.orElseSucceed(() => undefined),
  );
  return { budget, subscription, models } satisfies MistralAccountBodies;
});
