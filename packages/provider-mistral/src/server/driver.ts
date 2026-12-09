import { ProviderDriverKind, TextGenerationError } from "@t3tools/contracts";
import { MistralSettings } from "../settings.ts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as HttpClient from "effect/http/HttpClient";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import type * as Scope from "effect/Scope";

import type * as ProviderHost from "@t3tools/provider-core/server/ProviderHost";
import {
  defaultProviderContinuationIdentity,
  type ProviderDriver,
  type ProviderInstance,
} from "@t3tools/provider-core/server/driver";
import { ProviderDriverError } from "@t3tools/provider-core/server/errors";
import { mergeProviderInstanceEnvironment } from "@t3tools/provider-core/server/instanceEnvironment";
import { expandHomePath } from "@t3tools/provider-core/server/pathExpansion";
import { withInstanceIdentity } from "@t3tools/provider-core/server/instanceIdentity";
import { makeManualOnlyProviderMaintenanceCapabilities } from "@t3tools/provider-core/server/maintenanceResolver";
import { makeManagedServerProvider } from "@t3tools/provider-core/server/managedProvider";
import { checkWithOtherInstalls } from "@t3tools/provider-core/server/otherInstalls";
import {
  haveProviderSnapshotSettingsChanged,
  makeProviderSnapshotSettingsSource,
  type ProviderSnapshotSettings,
} from "@t3tools/provider-core/server/snapshotSettings";
import type { ProviderTextGeneration } from "@t3tools/provider-core/server/textGeneration";
import { type MistralAdapterV2DriverEnv, makeMistralAdapterV2Driver } from "./adapter.ts";
import { buildInitialMistralProviderSnapshot, checkMistralProviderStatus } from "./status.ts";
import { forgetVibeAuthStatus } from "./vibeAuthProbe.ts";
import { makeStudioKeyStore } from "./studioKey.ts";
import { makeVibeSubscriptionAuth } from "./vibeSignIn.ts";

const DRIVER_KIND = ProviderDriverKind.make("mistral");
const decodeMistralSettings = Schema.decodeSync(MistralSettings);
const MAINTENANCE = makeManualOnlyProviderMaintenanceCapabilities({
  provider: DRIVER_KIND,
  packageName: null,
});

const unsupportedTextGeneration: ProviderTextGeneration = (() => {
  const unsupported = (operation: string) =>
    Effect.fail(
      new TextGenerationError({
        operation,
        detail: "Mistral does not provide application text generation.",
      }),
    );
  return {
    generateCommitMessage: () => unsupported("generateCommitMessage"),
    generatePrContent: () => unsupported("generatePrContent"),
    generateBranchName: () => unsupported("generateBranchName"),
    generateThreadTitle: () => unsupported("generateThreadTitle"),
    generateReviewGuide: () => unsupported("generateReviewGuide"),
    generateTranscriptionPostProcessing: () => unsupported("generateTranscriptionPostProcessing"),
  };
})();

export type MistralDriverEnv =
  | MistralAdapterV2DriverEnv
  | ChildProcessSpawner.ChildProcessSpawner
  | SecureRandom.SecureRandom
  | HttpClient.HttpClient
  | ProviderHost.ProviderHost
  | FileSystem.FileSystem
  | Path.Path
  | Scope.Scope;

export const MistralDriver: ProviderDriver<MistralSettings, MistralDriverEnv> = {
  driverKind: DRIVER_KIND,
  metadata: {
    displayName: "Mistral",
    supportsMultipleInstances: true,
  },
  configSchema: MistralSettings,
  defaultConfig: (): MistralSettings => decodeMistralSettings({}),
  create: Effect.fn("MistralDriver.create")(function* ({
    instanceId,
    displayName,
    accentColor,
    environment,
    enabled,
    config,
    defaultRouteId,
    unstampedRouteId,
  }) {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const fileSystem = yield* FileSystem.FileSystem;
    const pathService = yield* Path.Path;
    const crypto = yield* SecureRandom.SecureRandom;
    const httpClient = yield* HttpClient.HttpClient;
    const processEnv = yield* mergeProviderInstanceEnvironment(
      environment,
      yield* HostProcess.Environment,
    );
    const homeDirectory = yield* HostProcess.HomeDirectory;
    // Only the instance's own environment overrides the Studio key, never the server's.
    const studio = yield* makeStudioKeyStore(
      instanceId,
      yield* mergeProviderInstanceEnvironment(environment, {}),
    );
    const continuationIdentity = defaultProviderContinuationIdentity({
      driverKind: DRIVER_KIND,
      instanceId,
    });
    const stampIdentity = withInstanceIdentity({
      instanceId,
      driverKind: DRIVER_KIND,
      displayName,
      accentColor,
      continuationGroupKey: continuationIdentity.continuationKey,
      defaultRouteId,
    });
    const effectiveConfig = {
      ...config,
      enabled,
      binaryPath: expandHomePath(config.binaryPath, homeDirectory),
    } satisfies MistralSettings;
    const snapshotSettings = yield* makeProviderSnapshotSettingsSource(effectiveConfig);
    const snapshot = yield* makeManagedServerProvider<ProviderSnapshotSettings<MistralSettings>>({
      resolveMaintenance: () => Effect.succeed(MAINTENANCE),
      getSettings: snapshotSettings.getSettings,
      streamSettings: snapshotSettings.streamSettings,
      haveSettingsChanged: haveProviderSnapshotSettingsChanged,
      initialSnapshot: (settings) =>
        buildInitialMistralProviderSnapshot(settings.provider).pipe(Effect.map(stampIdentity)),
      checkProvider: checkWithOtherInstalls(
        studio.read.pipe(
          Effect.flatMap((studioKey) =>
            checkMistralProviderStatus(effectiveConfig, processEnv, studioKey, homeDirectory),
          ),
          Effect.map(stampIdentity),
          Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
          Effect.provideService(SecureRandom.SecureRandom, crypto),
          Effect.provideService(HttpClient.HttpClient, httpClient),
          Effect.provideService(FileSystem.FileSystem, fileSystem),
          Effect.provideService(Path.Path, pathService),
        ),
        {
          command: "vibe-acp",
          binaryPath: effectiveConfig.binaryPath || "vibe-acp",
          fileSystem,
          path: pathService,
          spawner,
        },
      ),
    }).pipe(
      Effect.mapError(
        (cause) =>
          new ProviderDriverError({
            driver: DRIVER_KIND,
            instanceId,
            detail: "Failed to build Mistral snapshot.",
            cause,
          }),
      ),
    );

    const auth = yield* makeVibeSubscriptionAuth({
      instanceId,
      command: effectiveConfig.binaryPath || "vibe-acp",
      environment: processEnv,
      onChanged: Effect.sync(forgetVibeAuthStatus).pipe(
        Effect.andThen(snapshot.refresh),
        Effect.asVoid,
      ),
      studio,
      vibeHome: { environment: processEnv, homeDirectory },
    }).pipe(
      Effect.mapError(
        (cause) =>
          new ProviderDriverError({
            driver: DRIVER_KIND,
            instanceId,
            detail: "Failed to prepare Mistral sign-in.",
            cause,
          }),
      ),
    );

    const chatFallbackRoute =
      unstampedRouteId === undefined
        ? defaultRouteId
        : unstampedRouteId === "plan"
          ? undefined
          : unstampedRouteId;
    const orchestrationAdapter = yield* makeMistralAdapterV2Driver(studio.read)
      .create({
        instanceId,
        displayName,
        accentColor,
        environment,
        enabled,
        config: effectiveConfig,
        // The adapter's default is what a chat that named no route spends. "plan" there means
        // whichever way Mistral paid before a default was chosen, which the adapter works out.
        ...(chatFallbackRoute === undefined ? {} : { defaultRouteId: chatFallbackRoute }),
      })
      .pipe(
        Effect.mapError(
          (cause) =>
            new ProviderDriverError({
              driver: DRIVER_KIND,
              instanceId,
              detail: "Failed to build Mistral orchestration adapter.",
              cause,
            }),
        ),
      );

    return {
      instanceId,
      driverKind: DRIVER_KIND,
      continuationIdentity,
      displayName,
      accentColor,
      enabled,
      snapshot,
      orchestrationAdapter,
      textGeneration: unsupportedTextGeneration,
      auth,
    } satisfies ProviderInstance;
  }),
};
