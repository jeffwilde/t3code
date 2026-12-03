import type { ProviderInstanceId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import * as ProviderHost from "@t3tools/provider-core/server/ProviderHost";

import { MISTRAL_API_KEY_ENV } from "./billing.ts";

/** W6's name for the api route's key, as its routeCredentialVariable builds it. */
export const MISTRAL_API_ROUTE_KEY_ENV = "T3CODE_ROUTE_API__MISTRAL_API_KEY";

/**
 * The Mistral AI Studio API key that funds the `api` route. A key in the instance environment
 * (W6's route variable, else `MISTRAL_API_KEY`) is the installation's; otherwise the key signed in
 * through the app, kept in T3's credential store for this instance.
 */
export const makeStudioKeyStore = Effect.fn("makeStudioKeyStore")(function* (
  instanceId: ProviderInstanceId,
  environment: NodeJS.ProcessEnv,
) {
  const credentials = yield* (yield* ProviderHost.ProviderHost).credentials("mistral", instanceId);
  const configured =
    environment[MISTRAL_API_ROUTE_KEY_ENV]?.trim() ||
    environment[MISTRAL_API_KEY_ENV]?.trim() ||
    undefined;
  const stored = credentials.get.pipe(
    Effect.map((bytes) =>
      Option.match(bytes, {
        onNone: () => undefined,
        onSome: (value) => new TextDecoder().decode(value).trim() || undefined,
      }),
    ),
    Effect.orElseSucceed(() => undefined),
  );
  return {
    binding: credentials.binding,
    /** Whether the key comes from the instance environment, which the app does not change. */
    configured: configured !== undefined,
    read: configured === undefined ? stored : Effect.succeed<string | undefined>(configured),
    save: (key: string) => credentials.set(new TextEncoder().encode(key)),
    clear: credentials.remove,
  };
});

export type StudioKeyStore = Effect.Success<ReturnType<typeof makeStudioKeyStore>>;
