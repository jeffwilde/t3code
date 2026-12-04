import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  EnvironmentId,
  ProviderInstanceId,
  ProviderSetupError,
  type ProviderAuthState,
} from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Redacted from "effect/Redacted";
import * as Stream from "effect/Stream";
import * as ChildProcess from "effect/process/ChildProcess";
import { spawnAndCollect } from "@t3tools/provider-core/server/snapshotProbe";

import {
  GROK_BROKERED_METHOD_ID,
  GROK_DEVICE_METHOD_ID,
  GROK_XAI_AUTH_ENTRY,
  GrokCustodian,
  encodeGrokBrokerBinding,
  grokBorrowedTokenFiles,
  issueGrokBrokeredToken,
  layerCustodian,
  parseGrokAuthFile,
  type GrokBrokerBinding,
  type GrokBrokerBindingStore,
  type GrokBrokeredToken,
  type GrokBrokerReason,
} from "./broker.ts";
import { makeGrokAuth, makeGrokBorrowedAccess, parseGrokDeviceLogin } from "./signIn.ts";

const INSTANCE = ProviderInstanceId.make("grok");
const OWNER = "owner-session";
const windowsHost = HostProcess.Platform.defaultValue() === "win32";

/** What `grok login --device-auth` 1.0.92 printed on a real Mac, codes changed. */
const REAL_DEVICE_OUTPUT =
  "\u0004\b\b\r\nTo sign in, open this URL in your browser:\r\n\r\n" +
  "  https://accounts.x.ai/oauth2/device?user_code=6BKC-ERGF\r\n\r\n" +
  "Confirm this code in your browser:\r\n\r\n  6BKC-ERGF\r\n\r\n" +
  "\u001b[90mOnly continue with a code you requested. Don't share it with anyone.\u001b[0m\r\n\r\n" +
  "Waiting for authorization...\r\n";

/**
 * A stand-in `grok`: `login --device-auth` prints a device code like the real one (or, with an
 * auth provider set, stores the provider's token the way Grok does), `logout` and `models` leave
 * marks in `$GROK_HOME`.
 */
const STUB_GROK = `#!/bin/sh
home="\${GROK_HOME:?}"
case "$1" in
  login)
    if [ -n "$GROK_AUTH_PROVIDER_COMMAND" ]; then
      out=$($GROK_AUTH_PROVIDER_COMMAND) || exit 1
      tok=$(printf '%s' "$out" | sed 's/.*"access_token":"\\([^"]*\\)".*/\\1/')
      printf '{"${GROK_XAI_AUTH_ENTRY}":{"key":"%s","auth_mode":"external","expires_at":"2099-01-01T00:00:00Z"}}' "$tok" > "$home/auth.json"
      echo hydrated >> "$home/marks"
      exit 0
    fi
    echo "To sign in, open this URL in your browser:" >&2
    echo "  https://accounts.x.ai/oauth2/device?user_code=TEST-CODE" >&2
    printf '\\033[90mOnly continue with a code you requested.\\033[0m\\n' >&2
    sleep 1
    exit "\${STUB_LOGIN_EXIT:-0}"
    ;;
  logout) echo logout >> "$home/marks"; exit 0 ;;
  models) echo models >> "$home/marks"; exit 0 ;;
esac
exit 2
`;

const setUp = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = yield* fileSystem.makeTempDirectoryScoped();
  const home = path.join(root, "grok-home");
  yield* fileSystem.makeDirectory(home, { recursive: true });
  const command = path.join(root, "grok");
  yield* fileSystem.writeFileString(command, STUB_GROK, { mode: 0o755 });
  yield* fileSystem.chmod(command, 0o755);
  const marks = fileSystem.readFileString(path.join(home, "marks")).pipe(
    Effect.map((text) => text.split("\n").filter(Boolean)),
    Effect.orElseSucceed(() => [] as Array<string>),
  );
  const environment: NodeJS.ProcessEnv = { ...(yield* HostProcess.Environment), GROK_HOME: home };
  return { root, home, command, marks, environment, fileSystem, path };
});

const waitFor = (
  auth: { readonly subscribe: (owner: string) => Stream.Stream<ProviderAuthState> },
  predicate: (state: ProviderAuthState) => boolean,
) =>
  auth
    .subscribe(OWNER)
    .pipe(Stream.filter(predicate), Stream.runHead, Effect.map(Option.getOrThrow));

const memoryBindingStore = (): GrokBrokerBindingStore & {
  readonly current: () => GrokBrokerBinding | undefined;
} => {
  let value: GrokBrokerBinding | undefined;
  return {
    current: () => value,
    read: Effect.sync(() => Option.fromNullishOr(value)),
    write: (binding) =>
      Effect.sync(() => {
        value = binding;
      }),
  };
};

it("reads the page and code from grok's real device-login output", () => {
  assert.deepEqual(parseGrokDeviceLogin(REAL_DEVICE_OUTPUT), {
    url: "https://accounts.x.ai/oauth2/device?user_code=6BKC-ERGF",
    userCode: "6BKC-ERGF",
  });
  // Partial output and pages outside xAI are not a sign-in to show.
  assert.isUndefined(parseGrokDeviceLogin("To sign in, open this URL in your browser:\r\n"));
  assert.isUndefined(
    parseGrokDeviceLogin("open https://evil.example/device?user_code=AAAA-BBBB now"),
  );
});

it("keeps a refresh token out of what it reads from auth.json", () => {
  const own = parseGrokAuthFile(
    JSON.stringify({
      [GROK_XAI_AUTH_ENTRY]: {
        key: "access",
        auth_mode: "oidc",
        refresh_token: "refresh",
        expires_at: "2026-12-04T23:25:00.471441Z",
        email: "someone@example.com",
      },
    }),
  );
  assert.deepEqual(own, {
    key: "access",
    expiresAtMs: Date.parse("2026-12-04T23:25:00.471441Z"),
    mode: "oidc",
    ownSignIn: true,
    email: "someone@example.com",
  });
  // A token this host borrowed is not its own to lend on.
  const borrowed = parseGrokAuthFile(
    JSON.stringify({
      [GROK_XAI_AUTH_ENTRY]: {
        key: "access",
        auth_mode: "external",
        expires_at: "2026-12-04T23:25:00Z",
      },
    }),
  );
  assert.isFalse(borrowed?.ownSignIn);
  assert.isUndefined(parseGrokAuthFile("not json"));
});

it.layer(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))("Grok Build sign-in", (it) => {
  it.effect.skipIf(windowsHost)(
    "signs in with xAI's device code, shown on any device, and signs out with grok logout",
    () =>
      Effect.gen(function* () {
        const { command, environment, marks } = yield* setUp;
        let changes = 0;
        const auth = yield* makeGrokAuth({
          instanceId: INSTANCE,
          command,
          environment,
          onChanged: Effect.sync(() => {
            changes += 1;
          }),
        });
        const listed = yield* waitFor(auth, (state) => (state.methods?.length ?? 0) > 0);
        assert.deepEqual(
          listed.methods?.map((method) => [
            method.id,
            method.credentialScope,
            method.remoteCapable,
            method.preferred,
          ]),
          [[GROK_DEVICE_METHOD_ID, "per-host", true, true]],
        );
        yield* auth.start(OWNER, Effect.void, GROK_DEVICE_METHOD_ID);
        const shown = yield* waitFor(auth, (state) => state.interaction?.type === "deviceCode");
        assert.deepEqual(shown.interaction, {
          type: "deviceCode",
          id: shown.flowId!,
          url: "https://accounts.x.ai/oauth2/device?user_code=TEST-CODE",
          userCode: "TEST-CODE",
        });
        yield* waitFor(auth, (state) => state.phase === "succeeded");
        assert.equal(changes, 1);

        yield* auth.logout(Effect.void);
        assert.deepEqual(yield* marks, ["logout"]);
        assert.equal(changes, 2);
      }).pipe(Effect.scoped),
  );

  it.effect.skipIf(windowsHost)("reports a device login that did not finish", () =>
    Effect.gen(function* () {
      const { command, environment } = yield* setUp;
      const auth = yield* makeGrokAuth({
        instanceId: INSTANCE,
        command,
        environment: { ...environment, STUB_LOGIN_EXIT: "1" },
        onChanged: Effect.void,
      });
      yield* auth.start(OWNER, Effect.void, GROK_DEVICE_METHOD_ID);
      const failed = yield* waitFor(auth, (state) => state.phase === "failed");
      assert.equal(failed.message, "The xAI sign-in did not finish. Start again.");
    }).pipe(Effect.scoped),
  );

  it.effect("offers no sign-in when the connection's settings hold an xAI API key", () =>
    Effect.gen(function* () {
      const auth = yield* makeGrokAuth({
        instanceId: INSTANCE,
        command: "grok",
        environment: { XAI_API_KEY: "xai-key" },
        onChanged: Effect.void,
      });
      const state = yield* waitFor(auth, (state) => state.methods !== undefined);
      assert.deepEqual(state.methods, []);
    }).pipe(Effect.scoped),
  );

  it.effect.skipIf(windowsHost)(
    "a member host borrows the custodian's token, keeps it fresh, and hands it to grok",
    () =>
      Effect.gen(function* () {
        const { root, home, command, environment, marks, fileSystem, path } = yield* setUp;
        const store = memoryBindingStore();
        const files = grokBorrowedTokenFiles(path.join(root, "state"), INSTANCE, path);
        const fetched: Array<GrokBrokerReason> = [];
        const now = yield* Clock.currentTimeMillis;
        const borrowed = yield* makeGrokBorrowedAccess({
          instanceId: INSTANCE,
          command,
          environment,
          home,
          files,
          store,
          client: Option.some({
            fetch: (request) =>
              Effect.sync((): GrokBrokeredToken => {
                fetched.push(request.reason);
                return {
                  accessToken: `token-${fetched.length}`,
                  // The provider script compares with the real time, so expire far ahead of it.
                  expiresAtMs: 4_102_444_800_000,
                };
              }),
          }),
        });
        // Not bound yet: grok runs on this host's own sign-in.
        assert.deepEqual(yield* borrowed.spawnEnvironment, {});
        assert.deepEqual(fetched, []);

        let changes = 0;
        const auth = yield* makeGrokAuth({
          instanceId: INSTANCE,
          command,
          environment,
          onChanged: Effect.sync(() => {
            changes += 1;
          }),
          borrowed,
        });
        assert.equal(auth.credentialScope, "fleet-brokered");
        const binding = { custodian: EnvironmentId.make("host-apex"), credentialId: "grok-xai" };
        const installed = yield* auth.installStaticCredential!(
          GROK_BROKERED_METHOD_ID,
          Redacted.make(encodeGrokBrokerBinding(binding)),
          Effect.void,
        );
        assert.equal(installed.phase, "succeeded");
        assert.deepEqual(store.current(), binding);
        assert.deepEqual(fetched, ["initial"]);
        assert.equal(changes, 1);
        // This host had no sign-in, so grok took the borrowed token at once.
        assert.deepEqual(yield* marks, ["hydrated"]);
        assert.include(
          yield* fileSystem.readFileString(path.join(home, "auth.json")),
          '"key":"token-1"',
        );
        // The token is readable by this user only.
        assert.equal((yield* fileSystem.stat(files.tokenPath)).mode & 0o077, 0);

        // Every grok spawn gets the provider script; a fresh token is not fetched again.
        assert.deepEqual(yield* borrowed.spawnEnvironment, {
          GROK_AUTH_PROVIDER_COMMAND: files.scriptPath,
        });
        assert.deepEqual(fetched, ["initial"]);
        // Grok's own refresh run gets the token and how long it has left.
        const printed = (yield* spawnAndCollect(
          files.scriptPath,
          ChildProcess.make(files.scriptPath, []),
        )).stdout;
        const parsed = JSON.parse(printed) as { access_token: string; expires_in: number };
        assert.equal(parsed.access_token, "token-1");
        assert.isAbove(parsed.expires_in, 5 * 60 * 60);

        // A refused token is replaced at once.
        yield* borrowed.ensure("unauthorized");
        assert.deepEqual(fetched, ["initial", "unauthorized"]);

        // Signing out here only stops borrowing: the custodian's sign-in is untouched.
        yield* auth.logout(Effect.void);
        assert.isUndefined(store.current());
        assert.isFalse(yield* fileSystem.exists(files.tokenPath));
        assert.notInclude(yield* marks, "logout");
        assert.deepEqual(yield* borrowed.spawnEnvironment, {});
      }).pipe(Effect.scoped),
  );

  it.effect("a custodian lends its own token and renews it near expiry", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const home = yield* fileSystem.makeTempDirectoryScoped();
      const now = yield* Clock.currentTimeMillis;
      const write = (key: string, mode: string, expiresAtMs: number) =>
        fileSystem.writeFileString(
          path.join(home, "auth.json"),
          JSON.stringify({
            [GROK_XAI_AUTH_ENTRY]: {
              key,
              auth_mode: mode,
              refresh_token: mode === "oidc" ? "refresh" : undefined,
              expires_at: DateTime.formatIso(DateTime.makeUnsafe(expiresAtMs)),
            },
          }),
        );
      let refreshes = 0;
      const refresh = Effect.suspend(() => {
        refreshes += 1;
        return write("renewed", "oidc", now + 6 * 60 * 60_000).pipe(Effect.orDie);
      });
      const issue = (reason: GrokBrokerReason) =>
        issueGrokBrokeredToken({ instanceId: INSTANCE, home, reason, refresh });

      yield* write("fresh", "oidc", now + 5 * 60 * 60_000);
      assert.equal((yield* issue("initial")).accessToken, "fresh");
      assert.equal(refreshes, 0);
      // A token with too little left, or one a member was refused with, is renewed first.
      yield* write("old", "oidc", now + 10 * 60_000);
      assert.equal((yield* issue("initial")).accessToken, "renewed");
      assert.equal((yield* issue("unauthorized")).accessToken, "renewed");
      assert.equal(refreshes, 2);
      // A borrowed token is never lent on.
      yield* write("borrowed", "external", now + 5 * 60 * 60_000);
      const refused = yield* Effect.flip(issue("initial"));
      assert.instanceOf(refused, ProviderSetupError);
    }).pipe(Effect.scoped),
  );

  it.effect("a custodian serves only registered instances and never a removed host", () =>
    Effect.gen(function* () {
      const custodian = yield* GrokCustodian;
      const apex = EnvironmentId.make("host-apex");
      const unregistered = yield* Effect.flip(
        custodian.issue({ instanceId: INSTANCE, requester: apex, reason: "initial" }),
      );
      assert.instanceOf(unregistered, ProviderSetupError);
      yield* custodian.register(INSTANCE, () =>
        Effect.succeed({ accessToken: "lent", expiresAtMs: 1 }),
      );
      assert.equal(
        (yield* custodian.issue({ instanceId: INSTANCE, requester: apex, reason: "initial" }))
          .accessToken,
        "lent",
      );
      yield* custodian.revoke(apex);
      const removed = yield* Effect.flip(
        custodian.issue({ instanceId: INSTANCE, requester: apex, reason: "initial" }),
      );
      assert.instanceOf(removed, ProviderSetupError);
    }).pipe(Effect.scoped, Effect.provide(layerCustodian)),
  );
});
