/**
 * Other installs of an agent's CLI on this host, beside the one the agent runs.
 *
 * The fleet pins each agent's binary through Nix and the server keeps those directories first
 * on PATH, so the agent always runs the pinned binary. Other copies (an auto-updated
 * ~/.local/bin/claude, a Homebrew codex) are only listed, with their versions, so the user can
 * pick one explicitly on the agent page. Nothing here changes which binary runs.
 */
import type { ServerProvider } from "@t3tools/contracts";
import {
  parseGenericCliVersion,
  spawnAndCollect,
} from "@t3tools/provider-core/server/snapshotProbe";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as ChildProcess from "effect/process/ChildProcess";

export type OtherInstall = NonNullable<ServerProvider["otherInstalls"]>[number];

const VERSION_TIMEOUT = "5 seconds";

/** Directories where agent installers put their CLIs, searched after PATH. */
const installerDirectories = (home: string, path: Path.Path): ReadonlyArray<string> => [
  path.join(home, ".local", "bin"),
  path.join(home, ".claude", "local"),
  path.join(home, ".npm-global", "bin"),
  path.join(home, ".bun", "bin"),
  path.join(home, ".volta", "bin"),
  "/opt/homebrew/bin",
  "/usr/local/bin",
];

/** `/Users/me/.local/bin/claude` reads as `~/.local/bin/claude`. */
export const displayInstallPath = (home: string, file: string): string =>
  home.length > 0 && file.startsWith(`${home}/`) ? `~${file.slice(home.length)}` : file;

const versionOf = Effect.fn("otherInstalls.versionOf")(function* (file: string) {
  const result = yield* spawnAndCollect(file, ChildProcess.make(file, ["--version"])).pipe(
    Effect.timeoutOption(VERSION_TIMEOUT),
    Effect.orElseSucceed(() => Option.none()),
  );
  return Option.isSome(result) && result.value.code === 0
    ? parseGenericCliVersion(`${result.value.stdout}\n${result.value.stderr}`)
    : null;
});

/**
 * Every executable named `command` on PATH or in an installer directory, except the one
 * `binaryPath` runs. `binaryPath` is the configured command (`claude`) or an absolute path.
 */
export const findOtherInstalls = Effect.fn("otherInstalls.find")(function* (
  command: string,
  binaryPath: string,
) {
  if ((yield* HostProcess.Platform) === "win32") return [] as ReadonlyArray<OtherInstall>;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const env = yield* HostProcess.Environment;
  const home = env.HOME ?? "";
  const pathEntries = (env.PATH ?? "").split(":").filter((entry) => entry.length > 0);
  const directories = [...new Set([...pathEntries, ...installerDirectories(home, path)])];

  const realFile = (file: string) =>
    fs.stat(file).pipe(
      Effect.flatMap((info) =>
        info.type === "File" && (Number(info.mode) & 0o111) !== 0
          ? fs.realPath(file).pipe(Effect.asSome)
          : Effect.succeed(Option.none<string>()),
      ),
      Effect.orElseSucceed(() => Option.none<string>()),
    );

  const found: Array<{ readonly file: string; readonly real: string }> = [];
  for (const directory of directories) {
    const file = path.join(directory, command);
    const real = yield* realFile(file);
    if (Option.isSome(real) && !found.some((entry) => entry.real === real.value)) {
      found.push({ file, real: real.value });
    }
  }

  const current = path.isAbsolute(binaryPath)
    ? yield* realFile(binaryPath)
    : // The first PATH hit is what the agent runs.
      Option.fromNullishOr(
        found.find((entry) => pathEntries.includes(path.dirname(entry.file)))?.real,
      );
  const others = found.filter((entry) => Option.isNone(current) || entry.real !== current.value);
  return yield* Effect.forEach(
    others,
    (entry) =>
      versionOf(entry.file).pipe(
        Effect.map((version): OtherInstall => ({
          path: entry.file,
          label: displayInstallPath(home, entry.file),
          version,
        })),
      ),
    { concurrency: 2 },
  );
});

/** Adds the other installs to an agent's snapshot; a failed search leaves it unchanged. */
export const withOtherInstalls = (snapshot: ServerProvider, command: string, binaryPath: string) =>
  findOtherInstalls(command, binaryPath).pipe(
    Effect.map((others) => (others.length > 0 ? { ...snapshot, otherInstalls: others } : snapshot)),
    Effect.catchCause(() => Effect.succeed(snapshot)),
  );
