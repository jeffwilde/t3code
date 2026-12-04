import {
  ProviderSetupError,
  type CredentialScope,
  type ProviderAuthMethod,
  type ProviderInstanceId,
} from "@t3tools/contracts";
import type { ProviderAuthController } from "@t3tools/provider-core/server/auth";
import * as ProviderAuthFlow from "@t3tools/provider-core/server/providerAuthFlow";
import { resolveSpawnCommand } from "@t3tools/shared/shell";
import * as Clock from "effect/Clock";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import {
  GROK_BROKERED_METHOD_ID,
  GROK_DEVICE_METHOD_ID,
  GROK_MEMBER_RENEW_MARGIN_MS,
  decodeGrokBrokerBinding,
  readBorrowedTokenExpiry,
  readGrokAuthEntry,
  removeBorrowedToken,
  writeBorrowedToken,
  type GrokBorrowedTokenFiles,
  type GrokBrokerBinding,
  type GrokBrokerBindingStore,
  type GrokBrokerClient,
  type GrokBrokerReason,
} from "./broker.ts";

/** Variables that point Grok at another sign-in; T3's own probes and logins drop them. */
const FOREIGN_AUTH_VARIABLES = ["GROK_AUTH_PROVIDER_COMMAND", "GROK_AUTH_EXPIRED"] as const;

export function withoutForeignAuth(environment: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const next = { ...environment };
  for (const name of FOREIGN_AUTH_VARIABLES) delete next[name];
  return next;
}

const ANSI = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*[A-Za-z]`, "g");

/**
 * Reads the page and code `grok login --device-auth` prints, for example
 * `https://accounts.x.ai/oauth2/device?user_code=ABCD-1234` and `ABCD-1234`.
 */
export function parseGrokDeviceLogin(
  output: string,
): { readonly url: string; readonly userCode: string } | undefined {
  const text = output.replace(ANSI, "");
  for (const match of text.matchAll(/https:\/\/[^\s"'<>]+/g)) {
    let url: URL;
    try {
      url = new URL(match[0]);
    } catch {
      continue;
    }
    if (url.username || url.password) continue;
    if (!/(^|\.)x\.ai$|(^|\.)grok\.com$/i.test(url.hostname)) continue;
    const userCode =
      url.searchParams.get("user_code")?.trim() ||
      /\b([A-Z0-9]{4,}-[A-Z0-9]{4,})\b/.exec(text.slice((match.index ?? 0) + match[0].length))?.[1];
    if (userCode && userCode.length <= 64) return { url: url.toString(), userCode };
  }
  return undefined;
}

export interface GrokDeviceLogin {
  readonly url: string;
  readonly userCode: string;
  readonly completed: Effect.Effect<number>;
}

const isSetupError = Schema.is(ProviderSetupError);

const setupError = (instanceId: ProviderInstanceId, operation: string, detail: string) =>
  new ProviderSetupError({ instanceId, operation, detail });

/** Spawns a `grok` subcommand for T3's own use: no foreign auth, no terminal, no stdin. */
const spawnGrok = Effect.fn("spawnGrok")(function* (
  command: string,
  args: ReadonlyArray<string>,
  environment: NodeJS.ProcessEnv,
) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const resolved = yield* resolveSpawnCommand(command, args, { env: environment });
  return yield* spawner.spawn(
    ChildProcess.make(resolved.command, resolved.args, {
      env: environment,
      shell: resolved.shell,
      stdin: "ignore",
    }),
  );
});

/**
 * Starts `grok login --device-auth` and waits for the page and code it prints. `undefined` when
 * Grok finished without one: its saved sign-in was still good, or it renewed it by itself.
 */
export const startGrokDeviceLogin = Effect.fn("startGrokDeviceLogin")(function* (input: {
  readonly instanceId: ProviderInstanceId;
  readonly command: string;
  readonly environment: NodeJS.ProcessEnv;
}) {
  const failure = (detail: string) => setupError(input.instanceId, "start", detail);
  const child = yield* spawnGrok(
    input.command,
    ["login", "--device-auth"],
    withoutForeignAuth(input.environment),
  ).pipe(Effect.mapError(() => failure("Grok Build could not start its sign-in on this host.")));
  const found = yield* Deferred.make<{ readonly url: string; readonly userCode: string }>();
  let output = "";
  const read = (stream: Stream.Stream<Uint8Array, unknown>) =>
    stream.pipe(
      Stream.decodeText(),
      Stream.runForEach((chunk) =>
        Effect.suspend(() => {
          // A device login prints a few lines; keep a bounded tail in case it prints more.
          output = (output + chunk).slice(-16_384);
          const parsed = parseGrokDeviceLogin(output);
          return parsed ? Deferred.succeed(found, parsed).pipe(Effect.asVoid) : Effect.void;
        }),
      ),
      Effect.ignore,
    );
  yield* Effect.forkScoped(read(child.stderr));
  yield* Effect.forkScoped(read(child.stdout));
  const exit = yield* Effect.forkScoped(child.exitCode.pipe(Effect.map(Number)));
  const first = yield* Effect.raceFirst(
    Deferred.await(found).pipe(Effect.map((login) => ({ _tag: "Login" as const, login }))),
    Fiber.join(exit).pipe(Effect.map((code) => ({ _tag: "Exited" as const, code }))),
  ).pipe(
    Effect.timeoutOrElse({
      duration: Duration.seconds(60),
      orElse: () => Effect.fail(failure("Grok Build did not show a sign-in code. Start again.")),
    }),
    Effect.mapError((cause) =>
      isSetupError(cause) ? cause : failure("Grok Build could not start its sign-in on this host."),
    ),
  );
  if (first._tag === "Exited") {
    if (first.code === 0) return undefined;
    return yield* failure("Grok Build could not start its sign-in on this host.");
  }
  return {
    ...first.login,
    completed: Fiber.join(exit).pipe(Effect.orElseSucceed(() => 1)),
  } satisfies GrokDeviceLogin;
});

/** Runs a short `grok` subcommand to completion; the exit code, or `undefined` on timeout. */
export const runGrokCommand = Effect.fn("runGrokCommand")(function* (
  command: string,
  args: ReadonlyArray<string>,
  environment: NodeJS.ProcessEnv,
  timeout: Duration.Input,
) {
  return yield* Effect.scoped(
    Effect.gen(function* () {
      const child = yield* spawnGrok(command, args, environment);
      yield* Effect.forkScoped(Stream.runDrain(child.stdout).pipe(Effect.ignore));
      yield* Effect.forkScoped(Stream.runDrain(child.stderr).pipe(Effect.ignore));
      return yield* child.exitCode.pipe(Effect.map(Number));
    }),
  ).pipe(
    Effect.timeoutOption(timeout),
    Effect.map(Option.getOrUndefined),
    Effect.orElseSucceed(() => undefined),
  );
});

/**
 * Makes this host's `grok` renew its own xAI token now. Grok renews a token it considers expired
 * when it starts; a large early-invalidation window makes any token count as expired, so it uses
 * its own refresh token, under its own lock, exactly as it does every few hours by itself.
 */
export const refreshGrokOwnToken = (command: string, environment: NodeJS.ProcessEnv) =>
  runGrokCommand(
    command,
    ["models"],
    { ...withoutForeignAuth(environment), GROK_AUTH_EARLY_INVALIDATION_SECS: "31536000" },
    Duration.seconds(60),
  );

/**
 * A member host's borrowed sign-in: keeps the token from the custodian fresh on disk and gives the
 * spawn environment that makes this host's `grok` read it.
 */
export interface GrokBorrowedAccess {
  /** Whether this instance takes its sign-in from another host. */
  readonly bound: Effect.Effect<boolean>;
  /** The variables a `grok` process needs to use the borrowed sign-in; empty when not bound. */
  readonly spawnEnvironment: Effect.Effect<Readonly<Record<string, string>>>;
  /** Fetches a token now if the one on disk is missing or close to expiry. */
  readonly ensure: (reason: GrokBrokerReason) => Effect.Effect<boolean>;
  readonly bind: (binding: GrokBrokerBinding) => Effect.Effect<void, ProviderSetupError>;
  readonly unbind: Effect.Effect<void, ProviderSetupError>;
}

export const makeGrokBorrowedAccess = Effect.fn("makeGrokBorrowedAccess")(function* (options: {
  readonly instanceId: ProviderInstanceId;
  readonly command: string;
  readonly environment: NodeJS.ProcessEnv;
  readonly home: string;
  readonly files: GrokBorrowedTokenFiles;
  readonly store: GrokBrokerBindingStore;
  readonly client: Option.Option<GrokBrokerClient["Service"]>;
}) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const lock = yield* Semaphore.make(1);
  const provide = <A, E>(
    effect: Effect.Effect<
      A,
      E,
      FileSystem.FileSystem | Path.Path | ChildProcessSpawner.ChildProcessSpawner
    >,
  ) =>
    effect.pipe(
      Effect.provideService(FileSystem.FileSystem, fileSystem),
      Effect.provideService(Path.Path, path),
      Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
    );
  const providerEnvironment = { GROK_AUTH_PROVIDER_COMMAND: options.files.scriptPath };

  const ensure = (reason: GrokBrokerReason) =>
    lock.withPermit(
      Effect.gen(function* () {
        const binding = yield* options.store.read;
        if (Option.isNone(binding) || Option.isNone(options.client)) return false;
        const now = yield* Clock.currentTimeMillis;
        const expiry = yield* provide(readBorrowedTokenExpiry(options.files));
        if (
          reason === "initial" &&
          expiry !== undefined &&
          expiry - now > GROK_MEMBER_RENEW_MARGIN_MS
        )
          return true;
        const token = yield* options.client.value
          .fetch({ ...binding.value, instanceId: options.instanceId, reason })
          .pipe(Effect.option);
        if (Option.isNone(token)) {
          yield* Effect.logWarning("grok.broker.unavailable", { instanceId: options.instanceId });
          return expiry !== undefined && expiry > now;
        }
        yield* provide(writeBorrowedToken(options.files, token.value)).pipe(
          Effect.catch((cause) =>
            Effect.logWarning("grok.broker.write-failed", {
              instanceId: options.instanceId,
              cause,
            }),
          ),
        );
        // Grok reads auth.json when it starts. Without a usable token there, have it take the
        // borrowed one now; a host with its own good sign-in keeps it until it next renews.
        const current = yield* provide(readGrokAuthEntry(options.home));
        if (current === undefined || current.expiresAtMs - now < GROK_MEMBER_RENEW_MARGIN_MS) {
          yield* provide(
            runGrokCommand(
              options.command,
              ["login", "--device-auth"],
              { ...withoutForeignAuth(options.environment), ...providerEnvironment },
              Duration.seconds(30),
            ),
          );
        }
        return true;
      }),
    );

  return {
    bound: Effect.map(options.store.read, Option.isSome),
    spawnEnvironment: ensure("initial").pipe(
      Effect.map((ready) => (ready ? providerEnvironment : {})),
    ),
    ensure,
    bind: (binding) => options.store.write(binding),
    unbind: options.store
      .write(undefined)
      .pipe(Effect.andThen(provide(removeBorrowedToken(options.files)))),
  } satisfies GrokBorrowedAccess;
});

export interface GrokAuthOptions {
  readonly instanceId: ProviderInstanceId;
  readonly command: string;
  readonly environment: NodeJS.ProcessEnv;
  readonly onChanged: Effect.Effect<void>;
  /** Fleet builds: the sign-in is lent to other hosts, and this host can borrow one. */
  readonly borrowed?: GrokBorrowedAccess;
}

export const makeGrokAuth = Effect.fn("makeGrokAuth")(function* (options: GrokAuthOptions) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const scope: CredentialScope = options.borrowed ? "fleet-brokered" : "per-host";
  const failure = (operation: string, detail: string) =>
    setupError(options.instanceId, operation, detail);
  const usesApiKey = Boolean(options.environment.XAI_API_KEY?.trim());
  const method: ProviderAuthMethod = {
    id: GROK_DEVICE_METHOD_ID,
    name: "Sign in with xAI",
    description: options.borrowed
      ? "Open the xAI page on any device and confirm the code. This host keeps the sign-in and lends short-lived tokens to your other hosts."
      : "Open the xAI page on any device and confirm the code. This host keeps the sign-in.",
    type: "agent",
    credentialScope: scope,
    remoteCapable: true,
    preferred: true,
  };

  const signIn = Effect.fn("GrokAuth.signIn")(function* (
    context: ProviderAuthFlow.ProviderAuthFlowContext,
  ) {
    const login = yield* startGrokDeviceLogin({
      instanceId: options.instanceId,
      command: options.command,
      environment: options.environment,
    }).pipe(Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner));
    if (login !== undefined) {
      yield* context.setInteraction({
        type: "deviceCode",
        id: context.flowId,
        url: login.url,
        userCode: login.userCode,
      });
      const code = yield* login.completed;
      if (code !== 0)
        return yield* failure("start", "The xAI sign-in did not finish. Start again.");
    }
    yield* context.verifying;
    // This host now has its own sign-in: it stops borrowing one.
    if (options.borrowed && (yield* options.borrowed.bound)) yield* options.borrowed.unbind;
    yield* options.onChanged;
  });

  const flow = yield* ProviderAuthFlow.make({
    instanceId: options.instanceId,
    credentialBinding: { owner: "provider", key: `grok-xai:${options.instanceId}` },
    methods: Effect.succeed(usesApiKey ? [] : [method]),
    defaultMethodId: GROK_DEVICE_METHOD_ID,
    timeoutMs: 15 * 60_000,
    authenticate: (methodId, context) =>
      usesApiKey
        ? Effect.fail(failure("start", "This connection uses the xAI API key in its settings."))
        : methodId === GROK_DEVICE_METHOD_ID
          ? signIn(context)
          : Effect.fail(failure("start", "Grok Build does not offer this sign-in method.")),
    logout: Effect.gen(function* () {
      if (options.borrowed && (yield* options.borrowed.bound)) {
        yield* options.borrowed.unbind;
        yield* options.onChanged;
        return "This host no longer uses the shared Grok Build sign-in.";
      }
      const code = yield* runGrokCommand(
        options.command,
        ["logout"],
        withoutForeignAuth(options.environment),
        Duration.seconds(30),
      ).pipe(Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner));
      if (code !== 0)
        return yield* failure("logout", "Grok Build could not sign out on this host.");
      yield* options.onChanged;
      return "Signed out of Grok Build.";
    }),
  });

  const borrowed = options.borrowed;
  const installStaticCredential: ProviderAuthController["installStaticCredential"] = borrowed
    ? (methodId, secret, stopSessions) =>
        Option.match(
          methodId === GROK_BROKERED_METHOD_ID
            ? decodeGrokBrokerBinding(Redacted.value(secret))
            : Option.none(),
          {
            onNone: () =>
              Effect.fail(failure("install", "This host does not accept that shared sign-in.")),
            onSome: (binding) =>
              flow.adoptCredentials!(
                Effect.gen(function* () {
                  yield* borrowed.bind(binding);
                  yield* borrowed.ensure("initial");
                  yield* options.onChanged;
                }),
                stopSessions,
              ),
          },
        )
    : undefined;

  return {
    ...flow,
    credentialScope: scope,
    ...(installStaticCredential ? { installStaticCredential } : {}),
  } satisfies ProviderAuthController;
});
