import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";

import { CursorKeyRenewalError, mintSuccessorCursorApiKey } from "./keyRenewal.ts";

const input = {
  backendUrl: "https://api2.cursor.sh/",
  apiKey: "test-only-current-key",
  name: "T3 Code - Grok Build",
  expiresAtMs: 1_800_000_000_000.7,
};

const backend = (
  requests: HttpClientRequest.HttpClientRequest[],
  status: { exchange?: number; create?: number } = {},
) =>
  HttpClient.make((request) => {
    requests.push(request);
    const create = request.url.endsWith("/CreateUserApiKey");
    return Effect.succeed(
      HttpClientResponse.fromWeb(
        request,
        Response.json(
          create ? { apiKey: "test-only-successor-key" } : { accessToken: "test-only-token" },
          { status: (create ? status.create : status.exchange) ?? 200 },
        ),
      ),
    );
  });

const bodyOf = (request: HttpClientRequest.HttpClientRequest) =>
  request.body._tag === "Uint8Array"
    ? JSON.parse(new TextDecoder().decode(request.body.body))
    : null;

it.effect("exchanges the key, then mints its successor over Connect JSON", () =>
  Effect.gen(function* () {
    const requests: HttpClientRequest.HttpClientRequest[] = [];
    const apiKey = yield* mintSuccessorCursorApiKey(input).pipe(
      Effect.provideService(HttpClient.HttpClient, backend(requests)),
    );
    expect(apiKey).toBe("test-only-successor-key");
    const [exchange, create] = requests;
    expect(exchange?.url).toBe("https://api2.cursor.sh/auth/exchange_user_api_key");
    expect(exchange?.headers.authorization).toBe("Bearer test-only-current-key");
    expect(create?.url).toBe(
      "https://api2.cursor.sh/aiserver.v1.DashboardService/CreateUserApiKey",
    );
    expect(create?.headers.authorization).toBe("Bearer test-only-token");
    expect(create?.headers["connect-protocol-version"]).toBe("1");
    expect(bodyOf(create!)).toEqual({ name: input.name, expiresAt: "1800000000000" });
  }),
);

it.effect.each([
  { name: "a refused exchange", status: { exchange: 401 }, step: "exchange", code: 401 },
  { name: "a refused mint", status: { create: 403 }, step: "create", code: 403 },
])("reports $name by step and status, without key text", ({ status, step, code }) =>
  Effect.gen(function* () {
    const result = yield* Effect.exit(
      mintSuccessorCursorApiKey(input).pipe(
        Effect.provideService(HttpClient.HttpClient, backend([], status)),
      ),
    );
    expect(Exit.isFailure(result)).toBe(true);
    if (Exit.isFailure(result)) {
      const error = result.cause.reasons.find((reason) => reason._tag === "Fail");
      expect(error && "error" in error ? error.error : undefined).toEqual(
        new CursorKeyRenewalError({ step: step as "exchange" | "create", status: code }),
      );
      expect(String(result.cause)).not.toContain("test-only");
    }
  }),
);

it.effect("omits expiresAt when the key should not expire", () =>
  Effect.gen(function* () {
    const requests: HttpClientRequest.HttpClientRequest[] = [];
    const { expiresAtMs: _expiry, ...withoutExpiry } = input;
    yield* mintSuccessorCursorApiKey(withoutExpiry).pipe(
      Effect.provideService(HttpClient.HttpClient, backend(requests)),
    );
    expect(bodyOf(requests[1]!)).toEqual({ name: input.name });
  }),
);
