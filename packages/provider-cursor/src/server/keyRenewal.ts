import type { ProviderInstanceId } from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import type * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";

/** `@cursor/sdk` mints login keys for 90 days (`DEFAULT_LOGIN_API_KEY_TTL_MS`). */
export const MINTED_KEY_TTL_MS = 90 * 24 * 60 * 60 * 1000;
/** A minted key is renewed once less than this is left, leaving room for retries. */
export const RENEWAL_WINDOW_MS = 14 * 24 * 60 * 60 * 1000;
/** A failed renewal is not retried sooner than this. */
export const RENEWAL_RETRY_MS = 6 * 60 * 60 * 1000;

const ExchangedToken = Schema.Struct({ accessToken: Schema.NonEmptyString });
const CreatedApiKey = Schema.Struct({ apiKey: Schema.NonEmptyString });

export class CursorKeyRenewalError extends Schema.TaggedError<CursorKeyRenewalError>()(
  "CursorKeyRenewalError",
  {
    step: Schema.Literals(["exchange", "create"]),
    status: Schema.optionalKey(Schema.Number),
  },
) {
  override get message(): string {
    return `Grok Build key renewal failed at ${this.step}${
      this.status === undefined ? "" : ` (HTTP ${this.status})`
    }.`;
  }
}

/**
 * Mints a successor user API key from a still-valid one. The key is traded for an access token
 * as `@cursor/sdk` does, then `DashboardService/CreateUserApiKey` mints the new key: the RPC the
 * SDK's own login calls after its browser step. Neither key nor token is logged or kept.
 */
export const mintSuccessorCursorApiKey = Effect.fn("mintSuccessorCursorApiKey")(function* (input: {
  readonly backendUrl: string;
  readonly apiKey: string;
  readonly name: string;
  /** Omitted: a key with no expiry, which the fleet never needs to renew. */
  readonly expiresAtMs?: number;
}) {
  const client = yield* HttpClient.HttpClient;
  const base = input.backendUrl.replace(/\/+$/, "");
  const call = <A>(
    step: "exchange" | "create",
    request: HttpClientRequest.HttpClientRequest,
    body: Schema.Codec<A, unknown>,
  ) =>
    client.execute(request).pipe(
      Effect.mapError(() => new CursorKeyRenewalError({ step })),
      Effect.flatMap((response) =>
        response.status >= 200 && response.status < 300
          ? HttpClientResponse.schemaBodyJson(body)(response).pipe(
              Effect.mapError(() => new CursorKeyRenewalError({ step })),
            )
          : Effect.fail(new CursorKeyRenewalError({ step, status: response.status })),
      ),
    );
  const exchanged = yield* call(
    "exchange",
    HttpClientRequest.post(`${base}/auth/exchange_user_api_key`).pipe(
      HttpClientRequest.bearerToken(input.apiKey),
      HttpClientRequest.bodyJsonUnsafe({}),
    ),
    ExchangedToken,
  );
  const created = yield* call(
    "create",
    HttpClientRequest.post(`${base}/aiserver.v1.DashboardService/CreateUserApiKey`).pipe(
      HttpClientRequest.bearerToken(exchanged.accessToken),
      HttpClientRequest.setHeaders({
        "connect-protocol-version": "1",
        "x-cursor-client-type": "cli",
      }),
      // Proto3 JSON carries int64 as a string.
      HttpClientRequest.bodyJsonUnsafe({
        name: input.name,
        ...(input.expiresAtMs === undefined
          ? {}
          : { expiresAt: String(Math.floor(input.expiresAtMs)) }),
      }),
    ),
    CreatedApiKey,
  );
  return created.apiKey;
}, Effect.timeout("20 seconds"));

export interface CursorKeyRenewedEvent {
  readonly instanceId: ProviderInstanceId;
  /** The method whose key was renewed; minted keys come only from browser sign-in. */
  readonly methodId: string;
  /** The replaced key's fleet text (`readCursorSharedCredential`'s form), for its fingerprint. */
  readonly predecessor: Redacted.Redacted<string>;
}

/**
 * Told when this host, the sign-in host, has stored a renewed key, so the fleet can offer the
 * successor to every holder (design 7.4 step 5). Optional: without it renewal stays local.
 */
export class CursorKeyRenewals extends Context.Service<
  CursorKeyRenewals,
  { readonly renewed: (event: CursorKeyRenewedEvent) => Effect.Effect<void> }
>()("@t3tools/provider-cursor/server/keyRenewal/CursorKeyRenewals") {}
