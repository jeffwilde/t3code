/**
 * A host re-checks an agent's sign-in only on evidence: its credential file changing, the macOS
 * login keychain changing for agents that keep their sign-in there, or the stored token's own
 * expiry (one re-check, scheduled from the token). Phones never ask; nothing polls.
 */
import type { ProviderInstanceId, ServerProvider } from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Clock from "effect/Clock";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Stream from "effect/Stream";

import { ProviderRegistry } from "./ProviderRegistry.ts";

/** A burst of writes (a token file and its lock) is one change. */
const SETTLE = Duration.seconds(2);
/** Many apps write the login keychain; a quiet spell is one change. */
const KEYCHAIN_SETTLE = Duration.seconds(10);
/** Checked a moment after the token expires, so the agent sees it expired. */
const AFTER_EXPIRY_MS = 5_000;

/** Files in an agent's home that hold or point at its sign-in. */
const CREDENTIAL_FILE =
  /^(auth\.json|\.credentials\.json|\.env|credentials(\.json)?|auth(\..+)?\.json|config\.toml|settings\.json)$/i;

export const isCredentialFile = (name: string): boolean => CREDENTIAL_FILE.test(name);

/** Credential files that can record when their token expires. */
const EXPIRING_FILES = [
  "auth.json",
  ".credentials.json",
  "credentials.json",
  "auth.oauth.json",
] as const;

/** Agents whose sign-in macOS keeps in the login keychain (Claude Code without a file). */
const KEYCHAIN_DRIVERS: ReadonlySet<string> = new Set(["claudeAgent"]);

/** The directory to watch for each agent instance that has one. */
export const credentialHomes = (
  providers: ReadonlyArray<ServerProvider>,
): ReadonlyArray<{
  readonly instanceId: ProviderInstanceId;
  readonly driver: string;
  readonly home: string;
}> =>
  providers.flatMap((provider) =>
    provider.enabled && provider.installed && provider.runtimePaths?.homePath !== undefined
      ? [
          {
            instanceId: provider.instanceId,
            driver: provider.driver,
            home: provider.runtimePaths.homePath,
          },
        ]
      : [],
  );

const jwtExpiryMs = (token: string): number | undefined => {
  const [, payload] = token.split(".");
  if (payload === undefined || token.split(".").length !== 3) return undefined;
  try {
    const decoded = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as {
      exp?: unknown;
    };
    return typeof decoded.exp === "number" ? decoded.exp * 1000 : undefined;
  } catch {
    return undefined;
  }
};

const EXPIRY_KEY = /^(expiresAt|expires_at|expiry|expiresOn|expires)$/i;

/** A recorded expiry in milliseconds: epoch seconds, epoch milliseconds, or an ISO date. */
const expiryValueMs = (value: unknown): number | undefined => {
  if (typeof value === "number" && Number.isFinite(value) && value > 0)
    return value < 1e12 ? value * 1000 : value;
  if (typeof value === "string") {
    const parsed = Date.parse(value);
    return Number.isNaN(parsed) ? undefined : parsed;
  }
  return undefined;
};

/**
 * Every expiry a stored credential records: `expiresAt`-style fields (Claude's
 * `claudeAiOauth.expiresAt`) and the `exp` of any JWT it holds (Codex's tokens).
 */
export function credentialExpiries(contents: string): ReadonlyArray<number> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(contents);
  } catch {
    return [];
  }
  const found: number[] = [];
  const walk = (value: unknown, depth: number) => {
    if (depth > 6 || value === null) return;
    if (typeof value === "string") {
      const exp = jwtExpiryMs(value);
      if (exp !== undefined) found.push(exp);
      return;
    }
    if (Array.isArray(value)) {
      for (const entry of value) walk(entry, depth + 1);
      return;
    }
    if (typeof value === "object") {
      for (const [key, entry] of Object.entries(value)) {
        const ms = EXPIRY_KEY.test(key) ? expiryValueMs(entry) : undefined;
        if (ms !== undefined) found.push(ms);
        else walk(entry, depth + 1);
      }
    }
  };
  walk(parsed, 0);
  return found;
}

/** The next expiry after `now`, or undefined when the credential records none still ahead. */
export const nextExpiry = (expiries: ReadonlyArray<number>, now: number): number | undefined =>
  expiries.filter((at) => at > now).sort((left, right) => left - right)[0];

const readNextExpiry = Effect.fn("credentialWatch.readNextExpiry")(function* (home: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const expiries: number[] = [];
  for (const name of EXPIRING_FILES) {
    const contents = yield* fs.readFileString(path.join(home, name)).pipe(Effect.option);
    if (Option.isSome(contents)) expiries.push(...credentialExpiries(contents.value));
  }
  return nextExpiry(expiries, yield* Clock.currentTimeMillis);
});

const recheck = Effect.fn("credentialWatch.recheck")(function* (
  instanceId: ProviderInstanceId,
  why: string,
) {
  const registry = yield* ProviderRegistry;
  yield* registry.refreshInstance(instanceId).pipe(
    Effect.asVoid,
    Effect.catchCause((cause) =>
      Effect.logWarning(`Could not re-check an agent after ${why}`, { instanceId, cause }),
    ),
  );
});

const watchHome = Effect.fn("credentialWatch.watchHome")(function* (
  instanceId: ProviderInstanceId,
  home: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  if (!(yield* fs.exists(home).pipe(Effect.orElseSucceed(() => false)))) return;

  // One re-check at the token's own expiry, rescheduled whenever the credential changes.
  let expiryFiber: Fiber.Fiber<void> | undefined;
  const scheduleExpiry = Effect.gen(function* () {
    if (expiryFiber !== undefined) yield* Fiber.interrupt(expiryFiber);
    expiryFiber = undefined;
    const at = yield* readNextExpiry(home);
    if (at === undefined) return;
    const wait = Math.max(0, at - (yield* Clock.currentTimeMillis)) + AFTER_EXPIRY_MS;
    expiryFiber = yield* Effect.sleep(Duration.millis(wait)).pipe(
      Effect.andThen(recheck(instanceId, "its token expired")),
      Effect.forkScoped,
    );
  });

  yield* scheduleExpiry;
  yield* fs.watch(home).pipe(
    Stream.filter((event) => isCredentialFile(path.basename(event.path))),
    Stream.debounce(SETTLE),
    Stream.runForEach(() =>
      recheck(instanceId, "its credential changed").pipe(Effect.andThen(scheduleExpiry)),
    ),
    Effect.catchCause((cause) =>
      Effect.logWarning("Could not watch an agent's credential", { instanceId, home, cause }),
    ),
  );
}, Effect.scoped);

/** macOS: the login keychain changed, so agents that keep their sign-in there are re-checked. */
const watchKeychain = Effect.fn("credentialWatch.watchKeychain")(function* (
  instanceIds: ReadonlyArray<ProviderInstanceId>,
) {
  if (instanceIds.length === 0 || (yield* HostProcess.Platform) !== "darwin") return;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const home = (yield* HostProcess.Environment).HOME;
  if (!home) return;
  const keychains = path.join(home, "Library", "Keychains");
  if (!(yield* fs.exists(keychains).pipe(Effect.orElseSucceed(() => false)))) return;
  yield* fs.watch(keychains).pipe(
    Stream.filter((event) => path.basename(event.path).startsWith("login.keychain")),
    Stream.debounce(KEYCHAIN_SETTLE),
    Stream.runForEach(() =>
      Effect.forEach(instanceIds, (instanceId) => recheck(instanceId, "the keychain changed"), {
        discard: true,
      }),
    ),
    Effect.catchCause((cause) =>
      Effect.logWarning("Could not watch the login keychain", { keychains, cause }),
    ),
  );
});

/** Watches every running agent's home, and the keychain for agents that sign in there. */
export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    const registry = yield* ProviderRegistry;
    const homes = credentialHomes(yield* registry.getProviders);
    yield* Effect.forEach(
      homes,
      ({ instanceId, home }) => watchHome(instanceId, home).pipe(Effect.forkScoped),
      { discard: true },
    );
    yield* watchKeychain(
      homes.filter((entry) => KEYCHAIN_DRIVERS.has(entry.driver)).map((entry) => entry.instanceId),
    ).pipe(Effect.forkScoped);
  }),
);
