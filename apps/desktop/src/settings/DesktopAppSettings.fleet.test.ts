import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import { afterAll, vi } from "vite-plus/test";

// The fleet flag is a build define read once at module load, so it is set before any import.
vi.hoisted(() => vi.stubGlobal("__T3CODE_FLEET_PRIVATE__", true));
afterAll(() => vi.unstubAllGlobals());

import * as DesktopConfig from "../app/DesktopConfig.ts";
import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";
import * as DesktopLifecycle from "../app/DesktopLifecycle.ts";
import * as DesktopShutdown from "../app/DesktopShutdown.ts";
import * as DesktopState from "../app/DesktopState.ts";
import * as ElectronApp from "../electron/ElectronApp.ts";
import * as ElectronTheme from "../electron/ElectronTheme.ts";
import {
  getLocalEnvironmentEnabled,
  setLocalEnvironmentEnabled,
} from "../ipc/methods/localEnvironment.ts";
import * as DesktopWindow from "../window/DesktopWindow.ts";
import * as DesktopAppSettings from "./DesktopAppSettings.ts";

const withFleetSettings = <A, E>(
  effect: Effect.Effect<
    A,
    E,
    | DesktopAppSettings.DesktopAppSettings
    | DesktopEnvironment.DesktopEnvironment
    | FileSystem.FileSystem
  >,
) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const baseDir = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-fleet-settings-" });
    const environment = DesktopEnvironment.layer({
      dirname: "/repo/apps/desktop/src",
      homeDirectory: baseDir,
      platform: "darwin",
      processArch: "arm64",
      appVersion: "0.1.14",
      appPath: "/repo",
      isPackaged: true,
      resourcesPath: "/missing/resources",
      runningUnderArm64Translation: false,
    }).pipe(
      Layer.provide(
        Layer.mergeAll(
          NodeServices.layer,
          NodeCrypto.layer,
          DesktopConfig.layerTest({ T3CODE_HOME: baseDir }),
        ),
      ),
    );
    return yield* effect.pipe(
      Effect.provide(
        DesktopAppSettings.layer.pipe(
          Layer.provideMerge(environment),
          Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
        ),
      ),
    );
  }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)), Effect.scoped);

describe("fleet desktop settings", () => {
  it.effect("never turns the app's own server on, whatever the settings file says", () =>
    withFleetSettings(
      Effect.gen(function* () {
        const environment = yield* DesktopEnvironment.DesktopEnvironment;
        const fileSystem = yield* FileSystem.FileSystem;
        const settings = yield* DesktopAppSettings.DesktopAppSettings;
        assert.isFalse(environment.defaultDesktopSettings.localEnvironmentEnabled);
        assert.isFalse((yield* settings.load).localEnvironmentEnabled);

        yield* fileSystem.makeDirectory(environment.stateDir, { recursive: true });
        yield* fileSystem.writeFileString(
          environment.desktopSettingsPath,
          `{ "localEnvironmentEnabled": true }\n`,
        );
        assert.isFalse((yield* settings.load).localEnvironmentEnabled);

        const change = yield* settings.setLocalEnvironmentEnabled(true);
        assert.isFalse(change.changed);
        assert.isFalse((yield* settings.get).localEnvironmentEnabled);
      }),
    ),
  );

  it.effect("ignores a request to turn the app's own server on without relaunching", () => {
    const relaunchReasons: Array<string> = [];
    return Effect.gen(function* () {
      yield* setLocalEnvironmentEnabled.handler(true);
      assert.isFalse(yield* getLocalEnvironmentEnabled.handler());
      assert.deepEqual(relaunchReasons, []);
    }).pipe(
      Effect.provide(
        Layer.mergeAll(
          DesktopAppSettings.layerTest(DesktopAppSettings.resolveDefaultDesktopSettings("0.1.14")),
          Layer.mock(DesktopLifecycle.DesktopLifecycle, {
            relaunch: (reason) => Effect.sync(() => relaunchReasons.push(reason)),
          }),
          DesktopShutdown.layer,
          DesktopState.layer,
          Layer.succeed(
            DesktopEnvironment.DesktopEnvironment,
            DesktopEnvironment.DesktopEnvironment.of(
              {} as DesktopEnvironment.DesktopEnvironment["Service"],
            ),
          ),
          Layer.mock(DesktopWindow.DesktopWindow, {}),
          Layer.mock(ElectronApp.ElectronApp, {}),
          Layer.mock(ElectronTheme.ElectronTheme, {}),
        ),
      ),
    );
  });
});
