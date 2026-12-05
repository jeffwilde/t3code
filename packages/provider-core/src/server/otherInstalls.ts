/**
 * Other installs of an agent's CLI on this host, beside the one the agent runs.
 *
 * The fleet pins each agent's binary through Nix and the server keeps those directories first
 * on PATH, so the agent always runs the pinned binary. Other copies (an auto-updated
 * ~/.local/bin/claude, a Homebrew codex) are only listed, with their versions, so the user can
 * pick one explicitly on the agent page. Nothing here changes which binary runs.
 */
import type { ServerProvider } from "@t3tools/contracts";
import { parseGenericCliVersion, spawnAndCollect } from "./snapshotProbe.ts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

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

/** Versions already read, by binary and its modification time: a check never re-runs them. */
const versions = new Map<string, { readonly stamp: string; readonly version: string | null }>();

const versionOf = Effect.fn("otherInstalls.versionOf")(function* (
  file: string,
  real: string,
  stamp: string,
  run: boolean,
) {
  const known = versions.get(file);
  if (known !== undefined && known.stamp === stamp) return known.version;
  const fromPath = yield* versionFromInstall(real);
  const version = fromPath ?? (run ? yield* readVersion(file) : null);
  versions.set(file, { stamp, version });
  return version;
});

/**
 * The version an install's own files name, without running it: a versioned directory
 * (~/.local/share/claude/versions/2.1.335, a Nix store or Homebrew Cellar path) or the
 * package.json of the npm package it belongs to.
 */
const versionFromInstall = Effect.fn("otherInstalls.versionFromInstall")(function* (real: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const named = /(?:^|[/-])v?(\d+\.\d+\.\d+(?:[-+.][0-9A-Za-z.]+)?)(?=\/|$)/.exec(real);
  if (named?.[1] !== undefined) return named[1];
  let directory = path.dirname(real);
  for (let depth = 0; depth < 4; depth += 1) {
    const manifest = yield* fs
      .readFileString(path.join(directory, "package.json"))
      .pipe(Effect.option);
    if (Option.isSome(manifest)) {
      const version = /"version"\s*:\s*"([^"]+)"/.exec(manifest.value)?.[1];
      if (version !== undefined) return version;
    }
    directory = path.dirname(directory);
  }
  return null;
});

const readVersion = Effect.fn("otherInstalls.readVersion")(function* (file: string) {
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
  /** Run an install's `--version` when its files do not name its version. */
  runForVersion = true,
) {
  if ((yield* HostProcess.Platform) === "win32") return [] as ReadonlyArray<OtherInstall>;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const env = yield* HostProcess.Environment;
  const home = env.HOME ?? "";
  const pathEntries = (env.PATH ?? "").split(":").filter((entry) => entry.length > 0);
  const directories = [...new Set([...pathEntries, ...installerDirectories(home, path)])];

  const stamps = new Map<string, string>();
  const realFile = (file: string) =>
    fs.stat(file).pipe(
      Effect.flatMap((info) => {
        if (info.type !== "File" || (Number(info.mode) & 0o111) === 0)
          return Effect.succeed(Option.none<string>());
        stamps.set(file, `${Option.getOrUndefined(info.mtime)?.getTime() ?? ""}:${info.size}`);
        return fs.realPath(file).pipe(Effect.asSome);
      }),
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
      versionOf(entry.file, entry.real, stamps.get(entry.file) ?? "", runForVersion).pipe(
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
export const withOtherInstalls = (
  snapshot: ServerProvider,
  command: string,
  binaryPath: string,
  runForVersion = true,
) =>
  findOtherInstalls(command, binaryPath, runForVersion).pipe(
    Effect.map((others) => (others.length > 0 ? { ...snapshot, otherInstalls: others } : snapshot)),
    Effect.catchCause(() => Effect.succeed(snapshot)),
  );

/** Each CLI's other installs as last found, by command and the binary the agent runs. */
const found = new Map<string, ReadonlyArray<OtherInstall>>();
const searching = new Set<string>();

/**
 * A driver's check, with the other installs of its CLI as last found. The search runs beside
 * the check, never inside it, so a check takes no longer; its result joins the next check.
 */
export const checkWithOtherInstalls = <E, R>(
  check: Effect.Effect<ServerProvider, E, R>,
  input: {
    readonly command: string;
    readonly binaryPath: string;
    readonly fileSystem: FileSystem.FileSystem;
    readonly path: Path.Path;
    readonly spawner: ChildProcessSpawner.ChildProcessSpawner["Service"];
  },
): Effect.Effect<ServerProvider, E, R> => {
  const key = `${input.command}\u0000${input.binaryPath}`;
  const search = findOtherInstalls(input.command, input.binaryPath, false).pipe(
    Effect.tap((others) => Effect.sync(() => found.set(key, others))),
    Effect.ignoreCause,
    Effect.ensuring(Effect.sync(() => searching.delete(key))),
    Effect.provideService(FileSystem.FileSystem, input.fileSystem),
    Effect.provideService(Path.Path, input.path),
    Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, input.spawner),
  );
  return check.pipe(
    Effect.tap(() =>
      searching.has(key)
        ? Effect.void
        : Effect.sync(() => searching.add(key)).pipe(Effect.andThen(Effect.forkDetach(search))),
    ),
    Effect.map((snapshot) => {
      const others = found.get(key);
      return others !== undefined && others.length > 0
        ? { ...snapshot, otherInstalls: others }
        : snapshot;
    }),
  );
};
