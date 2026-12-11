import {
  ClaudeSettings,
  ProviderDriverKind,
  type ServerProvider,
  type ThreadId,
} from "@t3tools/contracts";
import * as BurnRoutes from "@t3tools/provider-core/server/burnRoutes";
import * as Cache from "effect/Cache";
import type * as Cause from "effect/Cause";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { HttpClient } from "effect/http";
import { ChildProcessSpawner } from "effect/process";
import { makeUnavailableUsageLimits } from "@t3tools/provider-core/server/usageLimits";

import { makeClaudeTextGeneration } from "../../textGeneration/ClaudeTextGeneration.ts";
import * as ProviderLatestVersions from "@t3tools/provider-core/server/ProviderLatestVersions";
import * as ProviderHost from "@t3tools/provider-core/server/ProviderHost";
import * as ServerConfig from "../../config.ts";
import { expandHomePath } from "@t3tools/provider-core/server/pathExpansion";
import * as ProviderEventLoggers from "@t3tools/provider-core/server/ProviderEventLoggers";
import {
  createClaudeAdapterV2,
  resolveClaudeModeAvailability,
  type ClaudeAdapterV2DriverEnv,
} from "../../orchestration-v2/Adapters/ClaudeAdapterV2.ts";
import { ProviderDriverError } from "../Errors.ts";
import { makeClaudeAuth } from "../ClaudeAuth.ts";
import { makeIncludedApiRoute } from "../includedApiRoute.ts";
import {
  makeClaudeHostLoginConnection,
  offerClaudeHostLogin,
  runClaudeAuthLogout,
} from "../ClaudeHostLogin.ts";
import { makeClaudeSetupTokenConnection, writeClaudeOAuthToken } from "../ClaudeSetupToken.ts";
import * as ServerSettings from "../../serverSettings.ts";
import { claudeUsageReader } from "./claudeUsage.ts";
import { makeClaudeScopedLimitNames, recordClaudeUsageResponse } from "../claudeUsageLimits.ts";
import {
  CLAUDE_PLAN_LIMITS_MESSAGE,
  claudePlanResetsApply,
  claudePlanUsesSavedOAuth,
  holdsClaudeSubscription,
  holdsFullClaudeSignIn,
  makePlanLimitCache,
  makeUsageReadThrottle,
  readClaudePlanLimits,
} from "../claudePlanLimits.ts";
import * as ClaudeResetCredits from "../claudeResetCredits.ts";
import * as ResetCreditCoordinator from "../resetCreditCoordinator.ts";
import {
  checkClaudeProviderStatus,
  makePendingClaudeProvider,
  probeClaudeCapabilities,
  probeClaudeWorkspaceSnapshot,
  type ClaudeCapabilitiesProbe,
} from "../ClaudeProvider.ts";
import { makeManagedServerProvider } from "@t3tools/provider-core/server/managedProvider";
import * as ModelCatalog from "@t3tools/provider-core/server/ModelCatalog";
import {
  resolveClaudeModelCatalog,
  scopeClaudeUpgradeMessageToChannel,
} from "../ClaudeModelCatalog.ts";
import {
  makeClaudeCodeModelRoutes,
  resolveClaudeModelSettingsKey,
} from "../ClaudeCodeModelRoutes.ts";
import {
  defaultProviderContinuationIdentity,
  type ProviderDriver,
  type ProviderInstance,
} from "@t3tools/provider-core/server/driver";
import { withInstanceIdentity } from "@t3tools/provider-core/server/instanceIdentity";
import { enrichProviderSnapshotWithVersionAdvisory } from "@t3tools/provider-core/server/maintenanceResolver";
import {
  haveProviderSnapshotSettingsChanged,
  makeProviderSnapshotSettingsSource,
  type ProviderSnapshotSettings,
} from "@t3tools/provider-core/server/snapshotSettings";
import {
  makeClaudeCapabilitiesCacheKey,
  makeClaudeContinuationGroupKey,
  mergeClaudeProcessEnvironment,
  resolveClaudeHomePath,
} from "./ClaudeHome.ts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { withOtherInstalls } from "@t3tools/provider-core/server/otherInstalls";
import { fleetPrivateBuild } from "@t3tools/shared/otelEnvironment";
import { makeClaudeMaintenanceResolution } from "./ClaudeMaintenance.ts";
const decodeClaudeSettings = Schema.decodeSync(ClaudeSettings);

const DRIVER_KIND = ProviderDriverKind.make("claudeAgent");
const CAPABILITIES_PROBE_TTL = Duration.minutes(5);

const withoutUsage = (capabilities: ClaudeCapabilitiesProbe): ClaudeCapabilitiesProbe => {
  const result = { ...capabilities };
  delete result.usage;
  return result;
};

export type ClaudeDriverEnv =
  | ClaudeAdapterV2DriverEnv
  | ProviderHost.ProviderHost
  | ChildProcessSpawner.ChildProcessSpawner
  | ResetCreditCoordinator.ResetCreditCoordinator
  | SecureRandom.SecureRandom
  | FileSystem.FileSystem
  | HttpClient.HttpClient
  | ProviderLatestVersions.ProviderLatestVersions
  | ModelCatalog.ModelCatalog
  | Path.Path
  | ProviderEventLoggers.ProviderEventLoggers
  | ServerConfig.ServerConfig;

export const ClaudeDriver: ProviderDriver<ClaudeSettings, ClaudeDriverEnv, Path.Path> = {
  driverKind: DRIVER_KIND,
  metadata: {
    displayName: "Claude",
    supportsMultipleInstances: true,
  },
  configSchema: ClaudeSettings,
  defaultConfig: (): ClaudeSettings => decodeClaudeSettings({}),
  usage: claudeUsageReader,
  create: Effect.fn("ClaudeDriver.create")(function* ({
    instanceId,
    displayName,
    accentColor,
    environment,
    enabled,
    usageAccess = Effect.succeed(false),
    defaultRouteId,
    unstampedRouteId,
    config,
  }) {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const host = yield* ProviderHost.ProviderHost;
    // The server cwd is $HOME in packaged desktop builds, and `claude`
    // wrappers that scope themselves to their cwd refuse to run there.
    const { stateDir } = yield* ServerConfig.ServerConfig;
    const httpClient = yield* HttpClient.HttpClient;
    const hostEnvironment = yield* HostProcess.Environment;
    const hostPlatform = yield* HostProcess.Platform;
    const latestVersions = yield* ProviderLatestVersions.ProviderLatestVersions;
    const resetCreditCoordinator = yield* ResetCreditCoordinator.ResetCreditCoordinator;
    const catalogService = yield* ModelCatalog.ModelCatalog;
    const serverSettings = yield* Effect.serviceOption(ServerSettings.ServerSettingsService);
    const routeResolver = yield* Effect.serviceOption(BurnRoutes.BurnRouteResolver);
    const includedApi = yield* makeIncludedApiRoute({
      driver: "claudeAgent",
      instanceId,
      environment,
    });
    const modelCatalog = catalogService
      .current(DRIVER_KIND)
      .pipe(Effect.map(resolveClaudeModelCatalog));
    const processEnv = yield* mergeClaudeProcessEnvironment(
      { ...config, enabled },
      environment,
      process.env,
    );
    const fallbackContinuationIdentity = defaultProviderContinuationIdentity({
      driverKind: DRIVER_KIND,
      instanceId,
    });
    const homeDirectory = yield* HostProcess.HomeDirectory;
    const effectiveConfig = {
      ...config,
      enabled,
      binaryPath: expandHomePath(config.binaryPath, homeDirectory),
    } satisfies ClaudeSettings;
    const resolveMaintenance = yield* makeClaudeMaintenanceResolution({
      binaryPath: effectiveConfig.binaryPath,
      env: processEnv,
      npmCacheDir: path.join(host.paths.providerStatusCacheDir, "npm"),
    }).pipe(
      Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
      Effect.provideService(FileSystem.FileSystem, fileSystem),
      Effect.provideService(Path.Path, path),
      Effect.provideService(HttpClient.HttpClient, httpClient),
    );
    const continuationGroupKey = yield* makeClaudeContinuationGroupKey(effectiveConfig, processEnv);
    const configDir = yield* resolveClaudeHomePath(effectiveConfig, processEnv);
    const accountConfigPath = yield* ClaudeResetCredits.claudeAccountConfigPath(
      effectiveConfig.homePath.trim() || processEnv.CLAUDE_CONFIG_DIR?.trim()
        ? configDir
        : undefined,
    );
    const stampIdentity = withInstanceIdentity({
      instanceId,
      driverKind: DRIVER_KIND,
      displayName,
      accentColor,
      continuationGroupKey,
      defaultRouteId,
    });

    const scopedLimitNames = yield* makeClaudeScopedLimitNames;
    // The SDK's user source is the host's home, not a custom one; same rule as the adapter.
    const customHome =
      effectiveConfig.homePath.trim().length > 0 ||
      processEnv.CLAUDE_CONFIG_DIR !== (yield* HostProcess.Environment).CLAUDE_CONFIG_DIR;
    // Only a successful probe records routes, so a failed one never sends turns back to slugs
    // the backend rejects.
    const modelRoutes = yield* makeClaudeCodeModelRoutes(
      (cwd) =>
        resolveClaudeModelSettingsKey(
          customHome ? ["project", "local"] : ["user", "project", "local"],
          cwd,
        ).pipe(
          Effect.provideService(FileSystem.FileSystem, fileSystem),
          Effect.provideService(Path.Path, path),
        ),
      stateDir,
    );
    // Retain reports until the registry subscribes; end its listener on teardown.
    const workspaceRescans = yield* Queue.unbounded<string, Cause.Done>();
    yield* Effect.addFinalizer(() => Queue.end(workspaceRescans));
    const orchestrationAdapter = yield* createClaudeAdapterV2(
      {
        instanceId,
        displayName,
        accentColor,
        environment,
        enabled,
        config,
      },
      {
        scopedLimitNames,
        onUsageLimits: (update) => snapshot.applyUsageLimits(update),
        onSessionInit: (cwd) => Queue.offer(workspaceRescans, cwd).pipe(Effect.asVoid),
        modelCatalog,
        routeModelCatalog: modelRoutes.route,
        ...(Option.isSome(routeResolver)
          ? {
              resolveRoute: (routeId: string | undefined, threadId: ThreadId) =>
                includedApi.routeEnvironment.pipe(
                  Effect.flatMap((routeEnvironment) =>
                    routeResolver.value.resolveRoute({
                      instanceId,
                      routeId: routeId ?? unstampedRouteId ?? defaultRouteId,
                      threadId,
                      environment: routeEnvironment,
                    }),
                  ),
                ),
            }
          : {}),
      },
    ).pipe(
      Effect.mapError(
        (cause) =>
          new ProviderDriverError({
            driver: DRIVER_KIND,
            instanceId,
            detail: "Failed to build Claude orchestration adapter.",
            cause,
          }),
      ),
    );
    const textGeneration = yield* makeClaudeTextGeneration(
      effectiveConfig,
      processEnv,
      modelCatalog,
      modelRoutes.route,
    );

    // The organization ID comes from Claude's sign-in file, which T3 reads only with usage access.
    const readOrganizationId = usageAccess.pipe(
      Effect.flatMap((allowed) =>
        allowed ? ClaudeResetCredits.readClaudeOrganizationId(accountConfigPath) : Effect.undefined,
      ),
    );
    // Per-instance capabilities cache: keyed on binary + resolved HOME so
    // account-specific probes never share auth metadata across instances.
    // A transient miss may reuse the last account once, but its usage windows keep their age.
    const lastGoodCapabilities = yield* Ref.make<ClaudeCapabilitiesProbe | undefined>(undefined);
    const capabilitiesProbeCache = yield* Cache.makeWith(
      () =>
        probeClaudeCapabilities(effectiveConfig, processEnv, stateDir).pipe(
          Effect.flatMap((capabilities) =>
            readOrganizationId.pipe(
              Effect.map((workspaceId) => ({
                _tag: "fresh" as const,
                capabilities:
                  workspaceId === undefined ? capabilities : { ...capabilities, workspaceId },
              })),
            ),
          ),
          Effect.tap(({ capabilities }) =>
            Ref.set(lastGoodCapabilities, capabilities).pipe(
              Effect.andThen(modelRoutes.record(capabilities.models ?? [])),
            ),
          ),
          Effect.ensuring(modelRoutes.settle),
          Effect.catch((error) =>
            Ref.getAndSet(lastGoodCapabilities, undefined).pipe(
              Effect.flatMap((capabilities) =>
                capabilities === undefined
                  ? Effect.fail(error)
                  : readOrganizationId.pipe(
                      Effect.flatMap((workspaceId) =>
                        workspaceId === capabilities.workspaceId
                          ? Effect.succeed({
                              _tag: "fallback" as const,
                              capabilities: withoutUsage(capabilities),
                            })
                          : Effect.fail(error),
                      ),
                    ),
              ),
            ),
          ),
          Effect.provideService(FileSystem.FileSystem, fileSystem),
          Effect.provideService(Path.Path, path),
        ),
      {
        capacity: 1,
        timeToLive: (exit) =>
          // Only fresh usage earns the TTL; failures, fallbacks and usage-less probes retry.
          Exit.isSuccess(exit) &&
          exit.value._tag === "fresh" &&
          exit.value.capabilities.usage !== undefined
            ? CAPABILITIES_PROBE_TTL
            : Duration.zero,
      },
    );
    const capabilitiesCacheKey = yield* makeClaudeCapabilitiesCacheKey(
      effectiveConfig,
      stateDir,
      processEnv,
    );
    // A probe holds the organization ID only if access was allowed, so a changed answer probes again.
    const resolveCapabilities = usageAccess.pipe(
      Effect.flatMap((allowed) =>
        Cache.get(capabilitiesProbeCache, `${capabilitiesCacheKey}\0${allowed}`),
      ),
      Effect.map((result) => result.capabilities),
    );

    const planLimitCache = yield* makePlanLimitCache;
    // A signed-in host is asked for its limits at most every five minutes, ten after a decline.
    const usageReadThrottle = yield* makeUsageReadThrottle;
    const sharedClaudeToken = Boolean(processEnv.CLAUDE_CODE_OAUTH_TOKEN?.trim());
    const probePlanLimits = (environment: NodeJS.ProcessEnv) =>
      probeClaudeCapabilities(effectiveConfig, environment, stateDir, "usageOnly");
    const readPlanLimits = readClaudePlanLimits({
      processEnv,
      cache: planLimitCache,
      probe: probePlanLimits,
    });
    const resetCreditsFor = (version: string) =>
      usageAccess.pipe(
        Effect.flatMap((allowed) =>
          allowed
            ? ClaudeResetCredits.readClaudeResetCredits(configDir, version)
            : Effect.undefined,
        ),
        Effect.provideService(HttpClient.HttpClient, httpClient),
        Effect.provideService(FileSystem.FileSystem, fileSystem),
        Effect.provideService(Path.Path, path),
      );
    const usageFromCapabilities = (
      capabilities: ClaudeCapabilitiesProbe,
      oauthEnv: NodeJS.ProcessEnv,
      current: ServerProvider | undefined,
      version: string | undefined,
      checkedAt: string,
    ) =>
      Effect.gen(function* () {
        const usesSavedOAuth = claudePlanUsesSavedOAuth(capabilities, oauthEnv);
        const workspaceId = usesSavedOAuth ? yield* readOrganizationId : undefined;
        const auth =
          capabilities.email || workspaceId
            ? {
                ...(capabilities.email ? { email: capabilities.email } : {}),
                ...(workspaceId ? { workspaceId } : {}),
              }
            : undefined;
        const switchedAccount =
          (capabilities.email !== undefined &&
            current?.auth.email !== undefined &&
            capabilities.email.toLowerCase() !== current.auth.email.toLowerCase()) ||
          (workspaceId !== undefined &&
            current?.auth.workspaceId !== undefined &&
            workspaceId !== current.auth.workspaceId);
        if (switchedAccount) {
          yield* Ref.set(lastGoodCapabilities, undefined);
          yield* Cache.invalidateAll(capabilitiesProbeCache);
        }
        if (!capabilities.usage) {
          return {
            usageLimits: makeUnavailableUsageLimits({ checkedAt, reason: "probeFailed" }),
            ...(auth ? { auth } : {}),
          };
        }
        const usageLimits = yield* recordClaudeUsageResponse(scopedLimitNames, {
          response: capabilities.usage,
          checkedAt: capabilities.usageCheckedAt ?? checkedAt,
          signedIn: holdsClaudeSubscription(capabilities),
        });
        const resetCredits =
          claudePlanResetsApply({
            full: holdsFullClaudeSignIn(capabilities),
            usesSavedOAuth,
            unavailable: Boolean(usageLimits.unavailable),
            platform: hostPlatform,
          }) &&
          version &&
          (yield* usageAccess)
            ? yield* ClaudeResetCredits.readClaudeResetCredits(configDir, version)
            : undefined;
        return {
          usageLimits: resetCredits ? { ...usageLimits, resetCredits } : usageLimits,
          ...(auth ? { auth } : {}),
        };
      });
    const overlayPlanLimits = (provider: ServerProvider) =>
      Effect.gen(function* () {
        const read = yield* readPlanLimits;
        const checkedAt = provider.usageLimits?.checkedAt ?? provider.checkedAt;
        if (read._tag === "probe-failed") {
          // The shared token's own answer says "unsupported"; a host whose saved sign-in could not be
          // read right now is not one that needs a sign-in, and keeps its last reading.
          return provider.usageLimits === undefined || provider.usageLimits.unavailable
            ? {
                ...provider,
                usageLimits: makeUnavailableUsageLimits({ checkedAt, reason: "probeFailed" }),
              }
            : provider;
        }
        if (read._tag !== "full" || !read.probe.usage) {
          return {
            ...provider,
            usageLimits: makeUnavailableUsageLimits({
              checkedAt,
              reason: "unsupported",
              message: CLAUDE_PLAN_LIMITS_MESSAGE,
            }),
          };
        }
        const usageLimits = yield* recordClaudeUsageResponse(scopedLimitNames, {
          response: read.probe.usage,
          checkedAt: read.probe.usageCheckedAt ?? checkedAt,
          signedIn: holdsClaudeSubscription(read.probe),
        });
        const resetCredits =
          claudePlanResetsApply({
            full: true,
            usesSavedOAuth: claudePlanUsesSavedOAuth(read.probe, read.environment),
            unavailable: Boolean(usageLimits.unavailable),
            platform: hostPlatform,
          }) && provider.version
            ? yield* resetCreditsFor(provider.version)
            : undefined;
        return {
          ...provider,
          usageLimits: resetCredits ? { ...usageLimits, resetCredits } : usageLimits,
        };
      });

    const checkProvider = catalogService.refreshInBackground.pipe(
      Effect.andThen(
        modelCatalog.pipe(
          Effect.flatMap((catalog) =>
            checkClaudeProviderStatus(
              effectiveConfig,
              () => resolveCapabilities,
              processEnv,
              stateDir,
              catalog,
              scopedLimitNames,
              // A shared token is not a full sign-in. Resets are attached from the limits probe.
              sharedClaudeToken ? () => Effect.undefined : (version) => resetCreditsFor(version),
            ),
          ),
          Effect.flatMap((provider) =>
            sharedClaudeToken ? overlayPlanLimits(provider) : Effect.succeed(provider),
          ),
          Effect.tap((provider) =>
            provider.auth.status === "unauthenticated"
              ? planLimitCache.clear.pipe(
                  Effect.andThen(usageReadThrottle.clear),
                  Effect.andThen(Cache.invalidateAll(capabilitiesProbeCache)),
                )
              : Effect.void,
          ),
          Effect.map((provider) =>
            stampIdentity(offerClaudeHostLogin(provider, { canLogout: fleetPrivateBuild })),
          ),
          Effect.flatMap(includedApi.decorate),
        ),
      ),
      // Disabled, failed version checks and interruption never reach the probe.
      Effect.ensuring(modelRoutes.settle),
      Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
      Effect.provideService(FileSystem.FileSystem, fileSystem),
      Effect.provideService(Path.Path, path),
    );

    let readCurrentSnapshot: Effect.Effect<ServerProvider | undefined> = Effect.undefined;
    const checkUsageLimits = Effect.gen(function* () {
      if (!effectiveConfig.enabled) return undefined;
      const current = yield* readCurrentSnapshot;
      const version = current?.version ?? undefined;
      const checkedAt = DateTime.formatIso(yield* DateTime.now);
      if (sharedClaudeToken) {
        const read = yield* readPlanLimits;
        if (read._tag === "probe-failed") {
          return makeUnavailableUsageLimits({ checkedAt, reason: "probeFailed" });
        }
        if (read._tag === "unsupported") {
          return makeUnavailableUsageLimits({
            checkedAt,
            reason: "unsupported",
            message: CLAUDE_PLAN_LIMITS_MESSAGE,
          });
        }
        return yield* usageFromCapabilities(
          read.probe,
          read.environment,
          current,
          version,
          checkedAt,
        );
      }
      const probed = yield* usageReadThrottle
        .run(probeClaudeCapabilities(effectiveConfig, processEnv, stateDir, "usageOnly"))
        .pipe(Effect.result);
      if (probed._tag === "Failure") {
        return makeUnavailableUsageLimits({ checkedAt, reason: "probeFailed" });
      }
      return yield* usageFromCapabilities(probed.success, processEnv, current, version, checkedAt);
    }).pipe(
      Effect.provideService(HttpClient.HttpClient, httpClient),
      Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
      Effect.provideService(FileSystem.FileSystem, fileSystem),
      Effect.provideService(Path.Path, path),
    );

    const snapshotSettings = yield* makeProviderSnapshotSettingsSource(effectiveConfig);
    const snapshot = yield* makeManagedServerProvider<ProviderSnapshotSettings<ClaudeSettings>>({
      resolveMaintenance,
      getSettings: snapshotSettings.getSettings,
      streamSettings: snapshotSettings.streamSettings,
      haveSettingsChanged: haveProviderSnapshotSettingsChanged,
      initialSnapshot: (settings) =>
        modelCatalog.pipe(
          Effect.flatMap((catalog) => makePendingClaudeProvider(settings.provider, catalog)),
          Effect.map(stampIdentity),
        ),
      checkProvider,
      checkUsageLimits: checkUsageLimits.pipe(Effect.flatMap(includedApi.decorateUsage)),
      invalidateUsageCache: Cache.invalidateAll(capabilitiesProbeCache).pipe(
        Effect.andThen(usageReadThrottle.clear),
      ),
      awaitEnrichmentOnRefresh: true,
      enrichSnapshot: ({ settings, snapshot, publishSnapshot }) =>
        resolveMaintenance().pipe(
          Effect.flatMap((maintenanceCapabilities) =>
            enrichProviderSnapshotWithVersionAdvisory(snapshot, maintenanceCapabilities, {
              enableProviderUpdateChecks: settings.enableProviderUpdateChecks,
            }),
          ),
          Effect.flatMap((enrichedSnapshot) =>
            modelCatalog.pipe(
              Effect.map((catalog) =>
                scopeClaudeUpgradeMessageToChannel(catalog, enrichedSnapshot),
              ),
            ),
          ),
          Effect.provideService(HttpClient.HttpClient, httpClient),
          Effect.provideService(ProviderLatestVersions.ProviderLatestVersions, latestVersions),
          Effect.flatMap((enrichedSnapshot) =>
            withOtherInstalls(enrichedSnapshot, "claude", effectiveConfig.binaryPath).pipe(
              Effect.provideService(FileSystem.FileSystem, fileSystem),
              Effect.provideService(Path.Path, path),
              Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
              Effect.provideService(HostProcess.Environment, hostEnvironment),
              Effect.provideService(HostProcess.Platform, hostPlatform),
            ),
          ),
          Effect.flatMap((enrichedSnapshot) => publishSnapshot(enrichedSnapshot)),
        ),
    }).pipe(
      Effect.mapError(
        (cause) =>
          new ProviderDriverError({
            driver: DRIVER_KIND,
            instanceId,
            detail: `Failed to build Claude snapshot: ${cause.message ?? String(cause)}`,
            cause,
          }),
      ),
    );
    readCurrentSnapshot = snapshot.getSnapshot;

    // Same rules as Codex: serialised on the config directory that holds the
    // login, one request id kept until Claude answers (a cooldown or rate
    // limit is an answer), then a re-probe.
    const consumeResetCredit: NonNullable<ProviderInstance["consumeResetCredit"]> = Effect.fn(
      "ClaudeDriver.consumeResetCredit",
    )(
      function* (creditId) {
        const current = yield* snapshot.getSnapshot;
        const credits = current.usageLimits?.resetCredits;
        const grantId =
          creditId === undefined
            ? credits?.nextCreditId
            : credits?.options?.some((option) => option.creditId === creditId)
              ? creditId
              : undefined;
        if (!grantId || !current.version) return "noCredit" as const;
        const version = current.version;
        return yield* resetCreditCoordinator.redeem(
          configDir,
          (requestId) =>
            ClaudeResetCredits.consumeClaudeResetCredit({
              configDir,
              accountConfigPath,
              version,
              grantId,
              requestId,
            }),
          ClaudeResetCredits.isSettledClaudeResetCreditFailure,
        );
      },
      Effect.provideService(HttpClient.HttpClient, httpClient),
      Effect.provideService(FileSystem.FileSystem, fileSystem),
      Effect.provideService(Path.Path, path),
      Effect.mapError(
        (cause) =>
          new ProviderDriverError({
            driver: DRIVER_KIND,
            instanceId,
            detail:
              cause._tag === "ClaudeResetCreditError"
                ? cause.message
                : "Claude could not redeem the reset.",
            cause,
          }),
      ),
      Effect.tap((outcome) =>
        ResetCreditCoordinator.refreshAfterRedemption({
          outcome,
          getSnapshot: snapshot.getSnapshot,
          refresh: Cache.invalidateAll(capabilitiesProbeCache).pipe(
            Effect.andThen(snapshot.refresh),
          ),
        }).pipe(
          Effect.filterOrFail(
            (confirmed) => confirmed,
            () =>
              new ProviderDriverError({
                driver: DRIVER_KIND,
                instanceId,
                detail:
                  "The reset was applied, but Claude could not confirm the new limits. Refresh to check.",
              }),
          ),
        ),
      ),
    );

    return {
      instanceId,
      driverKind: DRIVER_KIND,
      continuationIdentity: {
        ...fallbackContinuationIdentity,
        continuationKey: continuationGroupKey,
      },
      displayName,
      accentColor,
      enabled,
      snapshot,
      invalidateCaches: Cache.invalidateAll(capabilitiesProbeCache),
      workspaceRescans: Stream.fromQueue(workspaceRescans),
      // Unreadable settings report no limit; the thread's own notice covers a refused mode.
      runtimeModeLimitsForCwd: (cwd: string) =>
        resolveClaudeModeAvailability({
          settings: effectiveConfig,
          homePath: configDir,
          customHome,
          cwd,
          fileSystem,
          path,
        }).pipe(
          Effect.map((availability) =>
            availability.autoDisabledBy === undefined
              ? []
              : [{ mode: "auto" as const, reason: availability.autoDisabledBy }],
          ),
          Effect.orElseSucceed(() => []),
          Effect.provideService(HostProcess.HomeDirectory, homeDirectory),
        ),
      snapshotForCwd: (cwd: string) =>
        snapshot.getSnapshot.pipe(
          Effect.flatMap((machineSnapshot) =>
            probeClaudeWorkspaceSnapshot(effectiveConfig, machineSnapshot, cwd, processEnv),
          ),
          Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
          Effect.provideService(FileSystem.FileSystem, fileSystem),
          Effect.provideService(Path.Path, path),
        ),
      orchestrationAdapter,
      textGeneration,
      consumeResetCredit,
      auth: yield* makeClaudeAuth({
        instanceId,
        includedApi: includedApi.store,
        onIncludedApiChanged: snapshot.refresh.pipe(Effect.ignore),
        connect: Effect.succeed(
          makeClaudeHostLoginConnection({
            instanceId,
            binaryPath: effectiveConfig.binaryPath,
            configDir,
            cwd: process.cwd(),
            environment: processEnv,
            spawner,
          }),
        ),
        onAuthenticated: planLimitCache.clear.pipe(
          Effect.andThen(usageReadThrottle.clear),
          Effect.andThen(Cache.invalidateAll(capabilitiesProbeCache)),
          Effect.andThen(snapshot.refresh),
          Effect.ignore,
        ),
        // Fleet builds prefer one long-lived sign-in shared by every host and sign out in the app.
        ...(fleetPrivateBuild && Option.isSome(serverSettings)
          ? {
              shared: {
                connect: Effect.succeed(
                  makeClaudeSetupTokenConnection({
                    instanceId,
                    binaryPath: effectiveConfig.binaryPath,
                    configDir,
                    cwd: process.cwd(),
                    environment: processEnv,
                  }),
                ),
                save: (token) => writeClaudeOAuthToken(serverSettings.value, instanceId, token),
              },
            }
          : {}),
        ...(fleetPrivateBuild
          ? {
              hostLogout: runClaudeAuthLogout({
                instanceId,
                binaryPath: effectiveConfig.binaryPath,
                configDir,
                cwd: process.cwd(),
                environment: processEnv,
                spawner,
              }),
            }
          : {}),
      }),
    } satisfies ProviderInstance;
  }),
};
