import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as PlatformError from "effect/PlatformError";

import { isReadOnlyInstall } from "./readOnlyInstall.ts";

const denied = (path: string) =>
  PlatformError.systemError({
    _tag: "PermissionDenied",
    module: "FileSystem",
    method: "access",
    pathOrDescriptor: path,
  });

/** `links` maps a launched path to its real path; only `writable` folders accept writes. */
const readOnly = (
  platform: NodeJS.Platform,
  executable: string,
  links: Record<string, string>,
  writable: ReadonlyArray<string>,
) =>
  isReadOnlyInstall(platform, executable).pipe(
    Effect.provide(
      Layer.mergeAll(
        FileSystem.layerNoop({
          realPath: (path) => Effect.succeed(links[path] ?? path),
          access: (path) => (writable.includes(path) ? Effect.void : Effect.fail(denied(path))),
        }),
        Path.layer,
      ),
    ),
  );

describe("read-only installs", () => {
  it.effect("follows a launcher into a read-only store", () =>
    Effect.gen(function* () {
      const store = "/nix/store/abc-robocode/Applications/RoboCode.app/Contents/MacOS/RoboCode";
      assert.isTrue(
        yield* readOnly(
          "darwin",
          "/Applications/Nix Apps/RoboCode.app/Contents/MacOS/RoboCode",
          { "/Applications/Nix Apps/RoboCode.app/Contents/MacOS/RoboCode": store },
          ["/Applications/Nix Apps"],
        ),
      );
    }),
  );

  it.effect("lets a bundle the user can replace update itself", () =>
    Effect.gen(function* () {
      assert.isFalse(
        yield* readOnly("darwin", "/Applications/RoboCode.app/Contents/MacOS/RoboCode", {}, [
          "/Applications/RoboCode.app",
          "/Applications",
        ]),
      );
      assert.isTrue(yield* readOnly("linux", "/opt/RoboCode/robocode", {}, ["/home/me"]));
    }),
  );
});
