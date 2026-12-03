import * as Effect from "effect/Effect";

import type { StudioKeyStore } from "../studioKey.ts";

/** A Studio key store for tests: `configured` acts like a key in the instance environment. */
export function memoryStudioKeyStore(initial?: string, configured = false) {
  let key = initial;
  const store = {
    binding: { owner: "t3", key: "mistral:test" },
    configured,
    read: Effect.sync(() => key),
    save: (next: string) =>
      Effect.sync(() => {
        key = next;
      }),
    clear: Effect.sync(() => {
      key = undefined;
    }),
  } satisfies StudioKeyStore;
  return { ...store, current: () => key };
}
