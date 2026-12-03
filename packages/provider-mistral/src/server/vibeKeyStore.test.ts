import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Redacted from "effect/Redacted";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";

import { readMistralSharedVibeKey } from "./sharing.ts";
import { readDotenvKey, readVibeKey, writeDotenvKey, writeVibeKey } from "./vibeKeyStore.ts";

const KEY = "test-only-vibe-key-00000001";

function securitySpawner(launches: string[], code: number, stdout: string) {
  return ChildProcessSpawner.make((command) => {
    if (ChildProcess.isStandardCommand(command))
      launches.push([command.command, ...command.args].join(" "));
    return Effect.succeed(
      ChildProcessSpawner.makeHandle({
        pid: ChildProcessSpawner.ProcessId(1),
        exitCode: Effect.succeed(ChildProcessSpawner.ExitCode(code)),
        exitStatus: Effect.succeed({ _tag: "Exited", code: ChildProcessSpawner.ExitCode(code) }),
        isRunning: Effect.succeed(false),
        kill: () => Effect.void,
        unref: Effect.succeed(Effect.void),
        stdin: Sink.drain,
        stdout: Stream.encodeText(Stream.make(stdout)),
        stderr: Stream.empty,
        all: Stream.empty,
        getInputFd: () => Sink.drain,
        getOutputFd: () => Stream.empty,
      }),
    );
  });
}

describe("Vibe key file", () => {
  it("reads the last assignment as python-dotenv does", () => {
    assert.equal(readDotenvKey(`OTHER=1\nMISTRAL_API_KEY='a'\nexport MISTRAL_API_KEY="b"\n`), "b");
    assert.equal(readDotenvKey("MISTRAL_API_KEY=plain # note\n"), "plain");
    assert.isUndefined(readDotenvKey("# MISTRAL_API_KEY=commented\nOTHER=1\n"));
    assert.isUndefined(readDotenvKey("MISTRAL_API_KEY=\n"));
  });

  it("replaces the key and keeps every other line", () => {
    assert.equal(
      writeDotenvKey("A=1\nMISTRAL_API_KEY='old'\nB=2\nexport MISTRAL_API_KEY=x\n", "new"),
      "A=1\nB=2\nMISTRAL_API_KEY='new'\n",
    );
    assert.equal(writeDotenvKey("", "new"), "MISTRAL_API_KEY='new'\n");
  });
});

it.layer(NodeServices.layer)("Vibe key store", (it) => {
  it.effect("writes the key owner-only into VIBE_HOME and reads it back", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const home = yield* fileSystem.makeTempDirectoryScoped();
      const vibeHome = path.join(home, "vibe-home");
      const location = { environment: { VIBE_HOME: vibeHome }, homeDirectory: home };
      yield* fileSystem.makeDirectory(vibeHome);
      yield* fileSystem.writeFileString(path.join(vibeHome, ".env"), "KEEP=1\n");
      yield* writeVibeKey(location, KEY);
      const envFile = path.join(vibeHome, ".env");
      assert.equal(yield* fileSystem.readFileString(envFile), `KEEP=1\nMISTRAL_API_KEY='${KEY}'\n`);
      assert.equal((yield* fileSystem.stat(envFile)).mode & 0o777, 0o600);
      const read = yield* readVibeKey({ ...location, platform: "linux" });
      assert.deepEqual(read, { found: true, key: KEY, source: "env-file" });
      const shared = yield* readMistralSharedVibeKey({ ...location, platform: "linux" });
      assert.equal(shared === undefined ? undefined : Redacted.value(shared), KEY);
    }),
  );

  it.effect("defaults to ~/.vibe and leaves a Linux keyring to per-host sign-in", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const home = yield* fileSystem.makeTempDirectoryScoped();
      const launches: string[] = [];
      const read = yield* readVibeKey({
        environment: {},
        homeDirectory: home,
        platform: "linux",
      }).pipe(
        Effect.provideService(
          ChildProcessSpawner.ChildProcessSpawner,
          securitySpawner(launches, 0, KEY),
        ),
      );
      assert.deepEqual(read, { found: false, reason: "unreadable" });
      assert.deepEqual(launches, []);
      yield* writeVibeKey({ environment: {}, homeDirectory: home }, KEY);
      assert.isTrue(yield* fileSystem.exists(`${home}/.vibe/.env`));
    }),
  );

  it.effect("reads the macOS keychain item Vibe writes, and reports a missing one", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const home = yield* fileSystem.makeTempDirectoryScoped();
      const location = { environment: {}, homeDirectory: home, platform: "darwin" as const };
      const launches: string[] = [];
      const found = yield* readVibeKey(location).pipe(
        Effect.provideService(
          ChildProcessSpawner.ChildProcessSpawner,
          securitySpawner(launches, 0, `${KEY}\n`),
        ),
      );
      assert.deepEqual(found, { found: true, key: KEY, source: "os-keyring" });
      assert.deepEqual(launches, [
        "/usr/bin/security find-generic-password -s ai.mistral.vibe -a MISTRAL_API_KEY -w",
      ]);
      const missing = yield* readVibeKey(location).pipe(
        Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, securitySpawner([], 44, "")),
      );
      assert.deepEqual(missing, { found: false, reason: "signed-out" });
    }),
  );
});
