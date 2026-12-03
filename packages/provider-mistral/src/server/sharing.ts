import type { ProviderInstanceId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";

import * as ProviderHost from "@t3tools/provider-core/server/ProviderHost";

import { readVibeKey, type VibeKeyLocation } from "./vibeKeyStore.ts";

/*
 * Keys for `installStaticCredential` on other hosts (Vibe: `browser-auth-delegated`, Studio:
 * `studio-api-key`). Undefined when unreadable (a Linux keyring): each host then signs in itself.
 * A key in the instance environment is never shared: it is the installation's configuration.
 */

export const readMistralSharedVibeKey = Effect.fn("readMistralSharedVibeKey")(function* (
  location: VibeKeyLocation,
) {
  const read = yield* readVibeKey(location);
  return read.found ? Redacted.make(read.key) : undefined;
});

export const readMistralSharedStudioKey = Effect.fn("readMistralSharedStudioKey")(function* (
  instanceId: ProviderInstanceId,
) {
  const credentials = yield* (yield* ProviderHost.ProviderHost).credentials("mistral", instanceId);
  const stored = yield* credentials.get.pipe(Effect.orElseSucceed(() => Option.none()));
  const key = Option.isSome(stored) ? new TextDecoder().decode(stored.value).trim() : "";
  return key ? Redacted.make(key) : undefined;
});
