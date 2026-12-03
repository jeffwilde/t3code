import type { SdkCredentialStore } from "@cursor/sdk";
import { ProviderSetupError, type ProviderInstanceId } from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";

import * as ProviderHost from "@t3tools/provider-core/server/ProviderHost";

const Credentials = Schema.fromJsonString(
  Schema.Struct({
    version: Schema.Literal(1),
    backendUrl: Schema.String,
    apiKey: Schema.String,
    createdAtMs: Schema.Finite,
    apiKeyExpiresAtMs: Schema.optionalKey(Schema.Finite),
    email: Schema.optionalKey(Schema.String),
    /** Installed from another host: only the host that signed in renews it (design 7.4). */
    follower: Schema.optionalKey(Schema.Boolean),
  }),
);

/** The SDK's stored sign-in plus T3's fleet marker; the SDK ignores the extra field. */
export type CursorStoredCredentials = typeof Credentials.Type;

const decodeCredentials = Schema.decodeUnknownEffect(Credentials);
// Field order here is the shared text's order.
const encodeShared = Schema.encodeEffect(
  Schema.fromJsonString(
    Schema.Struct({
      apiKey: Schema.String,
      backendUrl: Schema.String,
      apiKeyExpiresAtMs: Schema.optionalKey(Schema.Finite),
      email: Schema.optionalKey(Schema.String),
    }),
  ),
);
const encodeCredentials = Schema.encodeEffect(Credentials);

export const makeCursorCredentialStore = Effect.fn("makeCursorCredentialStore")(function* (
  instanceId: ProviderInstanceId,
  legacyFile?: string,
) {
  const credentials = yield* (yield* ProviderHost.ProviderHost).credentials("cursor", instanceId);
  if (legacyFile !== undefined) {
    const fileSystem = yield* FileSystem.FileSystem;
    yield* Effect.gen(function* () {
      const legacy = yield* fileSystem.readFileString(legacyFile).pipe(Effect.option);
      if (Option.isNone(legacy)) return;
      const stored = yield* credentials.get;
      const storedIsValid =
        Option.isSome(stored) &&
        Option.isSome(
          yield* decodeCredentials(new TextDecoder().decode(stored.value)).pipe(Effect.option),
        );
      if (
        !storedIsValid &&
        Option.isSome(yield* decodeCredentials(legacy.value).pipe(Effect.option))
      ) {
        yield* credentials.set(new TextEncoder().encode(legacy.value));
      }
      yield* fileSystem.remove(legacyFile);
    }).pipe(
      Effect.catch((error) =>
        Effect.logWarning("Could not migrate legacy Cursor credentials", error),
      ),
    );
  }
  const runPromise = Effect.runPromiseWith(yield* Effect.context<never>());
  const store: SdkCredentialStore = {
    load: () =>
      runPromise(
        credentials.get.pipe(
          Effect.flatMap(
            Option.match({
              onNone: () => Effect.undefined,
              onSome: (bytes) =>
                decodeCredentials(new TextDecoder().decode(bytes)).pipe(
                  Effect.orElseSucceed(() => undefined),
                ),
            }),
          ),
        ),
      ),
    // The SDK can supply undefined optional fields despite its exact optional types.
    save: (saved) => {
      const { email, apiKeyExpiresAtMs, follower, ...requiredFields } =
        saved as CursorStoredCredentials;
      return runPromise(
        encodeCredentials({
          ...requiredFields,
          ...(email === undefined ? {} : { email }),
          ...(apiKeyExpiresAtMs === undefined ? {} : { apiKeyExpiresAtMs }),
          ...(follower ? { follower } : {}),
        }).pipe(
          Effect.mapError(
            () =>
              new ProviderSetupError({
                instanceId,
                operation: "credentials",
                detail: "Grok Build returned an unsupported credential format.",
              }),
          ),
          Effect.flatMap((encoded) => credentials.set(new TextEncoder().encode(encoded))),
        ),
      );
    },
    clear: () => runPromise(credentials.remove),
  };
  return { store, binding: credentials.binding };
});

/** The unexpired API key from this instance's T3 sign-in, read without loading the SDK. */
export const readStoredCursorApiKey = Effect.fn("readStoredCursorApiKey")(function* (
  instanceId: ProviderInstanceId,
) {
  const stored = yield* (yield* (yield* ProviderHost.ProviderHost).credentials(
    "cursor",
    instanceId,
  )).get;
  if (Option.isNone(stored)) return undefined;
  const credentials = yield* decodeCredentials(new TextDecoder().decode(stored.value)).pipe(
    Effect.option,
  );
  if (Option.isNone(credentials)) return undefined;
  const { apiKey, apiKeyExpiresAtMs } = credentials.value;
  return apiKeyExpiresAtMs === undefined || apiKeyExpiresAtMs > (yield* Clock.currentTimeMillis)
    ? apiKey
    : undefined;
});

/**
 * This instance's Grok Build sign-in as the fleet propagates it, with the key's expiry. Canonical
 * (fixed fields and order, no per-host `createdAtMs`), so every holder of one key exports the same
 * text and fingerprint. Recipients pass it to `installStaticCredential("browser", secret)`.
 */
export const readCursorSharedCredential = Effect.fn("readCursorSharedCredential")(function* (
  instanceId: ProviderInstanceId,
) {
  const stored = yield* (yield* (yield* ProviderHost.ProviderHost).credentials(
    "cursor",
    instanceId,
  )).get;
  if (Option.isNone(stored)) return undefined;
  const credentials = yield* decodeCredentials(new TextDecoder().decode(stored.value)).pipe(
    Effect.option,
  );
  if (Option.isNone(credentials)) return undefined;
  const { apiKeyExpiresAtMs } = credentials.value;
  if (apiKeyExpiresAtMs !== undefined && apiKeyExpiresAtMs <= (yield* Clock.currentTimeMillis))
    return undefined;
  return yield* cursorSharedCredentialText(credentials.value);
});

/** The fleet's text for one key: the same on every holder, so its fingerprint matches. */
export const cursorSharedCredentialText = Effect.fn("cursorSharedCredentialText")(function* (
  credentials: Pick<
    CursorStoredCredentials,
    "apiKey" | "backendUrl" | "apiKeyExpiresAtMs" | "email"
  >,
) {
  const { apiKey, backendUrl, apiKeyExpiresAtMs, email } = credentials;
  const shared = yield* encodeShared({
    apiKey,
    backendUrl,
    ...(apiKeyExpiresAtMs === undefined ? {} : { apiKeyExpiresAtMs }),
    ...(email === undefined ? {} : { email }),
  }).pipe(Effect.option);
  return Option.isSome(shared) ? Redacted.make(shared.value) : undefined;
});
