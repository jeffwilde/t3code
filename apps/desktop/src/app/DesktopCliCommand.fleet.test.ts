import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import { afterAll, vi } from "vite-plus/test";

// The fleet flag is a build define read once at module load, so it is set before any import.
vi.hoisted(() => vi.stubGlobal("__T3CODE_FLEET_PRIVATE__", true));
afterAll(() => vi.unstubAllGlobals());

import * as DesktopCliCommand from "./DesktopCliCommand.ts";
import * as DesktopCliShim from "./DesktopCliShim.ts";
import * as DesktopEnvironment from "./DesktopEnvironment.ts";

it.layer(NodeServices.layer)("fleet t3 command", (it) => {
  it.effect("writes no launcher or link on first launch, on request or from Settings", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const home = yield* fs.makeTempDirectoryScoped();
      const baseDir = path.join(home, ".t3");
      const stateDir = path.join(baseDir, "userdata");
      yield* fs.makeDirectory(stateDir, { recursive: true });
      const environment = DesktopEnvironment.DesktopEnvironment.of({
        path,
        platform: "linux",
        isPackaged: true,
        homeDirectory: home,
        baseDir,
        stateDir,
        desktopSettingsPath: path.join(stateDir, "desktop-settings.json"),
        serverRoot: "/opt/RoboCode/resources/app.asar",
        appImagePath: Option.none(),
      } as unknown as DesktopEnvironment.DesktopEnvironment["Service"]);
      const command = yield* DesktopCliCommand.make.pipe(
        Effect.provideService(DesktopEnvironment.DesktopEnvironment, environment),
        Effect.provideService(HostProcess.Environment, { PATH: "", SHELL: "/bin/zsh" }),
      );

      yield* command.installOnFirstLaunch;
      const shim = yield* DesktopCliShim.install.pipe(
        Effect.provideService(DesktopEnvironment.DesktopEnvironment, environment),
      );
      const refused = yield* Effect.flip(command.install);

      expect(shim).toEqual(Option.none());
      expect(refused.message).toBe("This app has no t3 command.");
      expect((yield* command.state).supported).toBe(false);
      expect(yield* fs.exists(path.join(baseDir, "bin", "t3"))).toBe(false);
      expect(yield* fs.exists(path.join(home, ".local", "bin", "t3"))).toBe(false);
      expect(yield* fs.exists(path.join(stateDir, "cli-command-first-launch"))).toBe(false);
    }),
  );
});
