import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

/** Folders this copy must be able to write to replace itself: a macOS bundle and its folder. */
export function selfUpdateRoots(
  platform: NodeJS.Platform,
  executableRealPath: string,
  path: Path.Path,
): ReadonlyArray<string> {
  const bundleEnd = platform === "darwin" ? executableRealPath.indexOf(".app/") : -1;
  if (bundleEnd < 0) return [path.dirname(executableRealPath)];
  const bundle = executableRealPath.slice(0, bundleEnd + ".app".length);
  return [bundle, path.dirname(bundle)];
}

/**
 * A copy the user cannot write (a read-only store, a system-wide install) cannot replace itself:
 * its installation updates it. Unknown counts as writable, as before.
 */
export const isReadOnlyInstall = Effect.fn("desktop.updates.isReadOnlyInstall")(
  function* (platform: NodeJS.Platform, executablePath: string) {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const real = yield* fs.realPath(executablePath);
    for (const root of selfUpdateRoots(platform, real, path)) {
      const writable = yield* fs.access(root, { writable: true }).pipe(
        Effect.as(true),
        Effect.orElseSucceed(() => false),
      );
      if (!writable) return true;
    }
    return false;
  },
  Effect.orElseSucceed(() => false),
);

export const READ_ONLY_INSTALL_REASON =
  "This copy of the app cannot replace itself; its installation updates it.";
