/**
 * When an agent's credential changes in its home directory (sign-in, share, sign-out, or the
 * agent's own token refresh), the host checks that agent again and pushes the result to phones.
 * Phones never ask for a check, and nothing here runs on a timer.
 */
import type { ProviderInstanceId, ServerProvider } from "@t3tools/contracts";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Stream from "effect/Stream";

import { ProviderRegistry } from "./ProviderRegistry.ts";

/** A burst of writes (a token file and its lock) is one change. */
const SETTLE = Duration.seconds(2);

/** Files in an agent's home that hold or point at its sign-in. */
const CREDENTIAL_FILE =
  /^(auth\.json|\.credentials\.json|\.env|credentials(\.json)?|auth(\..+)?\.json|config\.toml|settings\.json)$/i;

export const isCredentialFile = (name: string): boolean => CREDENTIAL_FILE.test(name);

/** The directory to watch for each agent instance that has one. */
export const credentialHomes = (
  providers: ReadonlyArray<ServerProvider>,
): ReadonlyArray<{ readonly instanceId: ProviderInstanceId; readonly home: string }> =>
  providers.flatMap((provider) =>
    provider.enabled && provider.installed && provider.runtimePaths?.homePath !== undefined
      ? [{ instanceId: provider.instanceId, home: provider.runtimePaths.homePath }]
      : [],
  );

const watchHome = Effect.fn("credentialWatch.watchHome")(function* (
  instanceId: ProviderInstanceId,
  home: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const registry = yield* ProviderRegistry;
  if (!(yield* fs.exists(home).pipe(Effect.orElseSucceed(() => false)))) return;
  yield* fs.watch(home).pipe(
    Stream.filter((event) => isCredentialFile(path.basename(event.path))),
    Stream.debounce(SETTLE),
    Stream.runForEach(() =>
      registry.refreshInstance(instanceId).pipe(
        Effect.asVoid,
        Effect.catchCause((cause) =>
          Effect.logWarning("Could not re-check an agent after its credential changed", {
            instanceId,
            cause,
          }),
        ),
      ),
    ),
    Effect.catchCause((cause) =>
      Effect.logWarning("Could not watch an agent's credential", { instanceId, home, cause }),
    ),
  );
});

/** Watches every running agent's home; the set follows the providers as they come and go. */
export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    const registry = yield* ProviderRegistry;
    const providers = yield* registry.getProviders;
    yield* Effect.forEach(
      credentialHomes(providers),
      ({ instanceId, home }) => watchHome(instanceId, home).pipe(Effect.forkScoped),
      { discard: true },
    );
  }),
);
