// A fleet build, as every rc6 host runs: set before any module reads the flag.
import { vi } from "vite-plus/test";
vi.hoisted(() => {
  Object.assign(globalThis, { __T3CODE_FLEET_PRIVATE__: true });
});

import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { fleetSignInPlan } from "@t3tools/client-runtime/fleet";
import {
  EnvironmentId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderSetupError,
  type FleetHostProvider,
} from "@t3tools/contracts";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import * as ProviderEventLoggers from "@t3tools/provider-core/server/ProviderEventLoggers";
import * as ProviderLatestVersions from "@t3tools/provider-core/server/ProviderLatestVersions";
import * as OpenCodeRuntime from "@t3tools/provider-opencode/server/OpenCodeRuntime";
import * as OpenCodeServerLedger from "@t3tools/provider-opencode/server/OpenCodeServerLedger";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import { HttpClient, HttpClientResponse } from "effect/http";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as CodexInstallation from "./CodexInstallation.ts";
import * as CodexManagedTokenBroker from "./CodexManagedTokenBroker.ts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as FileSystem from "effect/FileSystem";
import * as BackgroundPolicy from "../background/BackgroundPolicy.ts";
import * as ServerConfig from "../config.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ProviderSessionManager from "../orchestration-v2/ProviderSessionManager.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as PortScanner from "../preview/PortScanner.ts";
import * as ServerSettingsModule from "../serverSettings.ts";
import * as AntigravityInstallation from "./AntigravityInstallation.ts";
import * as ModelManifest from "./ModelManifest.ts";
import * as ProviderAuthService from "./ProviderAuthService.ts";
import * as ProviderInstallationGate from "./ProviderInstallationGate.ts";
import * as ProviderInstanceRegistry from "./ProviderInstanceRegistry.ts";
import * as ProviderInstanceRegistryHydration from "./ProviderInstanceRegistryHydration.ts";
import * as ResetCreditCoordinator from "./resetCreditCoordinator.ts";

/**
 * The step that failed on the live fleet: the phone asking the coordinator how an agent signs in.
 * A real host: the built-in drivers' real instances and the real ProviderAuthService over them.
 * The phone's own plan then reads the methods the host answered with.
 */

const COORDINATOR = EnvironmentId.make("apex");
const OTHERS = ["macked", "p1", "mack"].map((name) => EnvironmentId.make(name));

const layerHttp = Layer.succeed(
  HttpClient.HttpClient,
  HttpClient.make((request) =>
    Effect.succeed(HttpClientResponse.fromWeb(request, Response.json({ version: "0.0.0" }))),
  ),
);

const layerBackground = Layer.mock(BackgroundPolicy.BackgroundPolicy)({
  reportClientActivity: () => Effect.void,
  removeRpcClient: () => Effect.void,
});

const enabled = (driver: string) => ({ driver: ProviderDriverKind.make(driver), enabled: true });

/** One host's real provider instances, with Grok Build and OpenCode turned on next to the defaults. */
const layerHost = ProviderInstanceRegistryHydration.layer.pipe(
  Layer.provide(
    Layer.mergeAll(
      PortScanner.layerTest,
      ProviderInstallationGate.layer,
      SqlitePersistence.layerMemory,
    ),
  ),
  Layer.provideMerge(AntigravityInstallation.AntigravityInstallation.layer),
  Layer.provideMerge(
    ServerSettingsModule.ServerSettingsService.layerTest({
      providerInstances: {
        [ProviderInstanceId.make("cursor")]: enabled("cursor"),
        [ProviderInstanceId.make("opencode")]: enabled("opencode"),
      },
    }),
  ),
  Layer.provideMerge(ServerSecretStore.layer),
  Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "t3-fleet-sign-in-" })),
  Layer.provideMerge(layerHttp),
  Layer.provideMerge(
    Layer.succeed(
      ProviderEventLoggers.ProviderEventLoggers,
      ProviderEventLoggers.NoOpProviderEventLoggers,
    ),
  ),
  Layer.provideMerge(ProviderLatestVersions.layer),
  Layer.provideMerge(McpProviderSessions.layer),
  Layer.provideMerge(ModelManifest.layerTest),
  Layer.provideMerge(ResetCreditCoordinator.layerTest),
  Layer.provideMerge(OpenCodeRuntime.layer.pipe(Layer.provide(OpenCodeServerLedger.layerTest))),
  Layer.provideMerge(layerBackground),
  Layer.provideMerge(
    Layer.mergeAll(
      NodeServices.layer,
      NodeCrypto.layer,
      Layer.mock(CodexManagedTokenBroker.CodexManagedTokenBroker)({
        endpoint: Effect.succeed("unused-private-pipe"),
      }),
      Layer.mock(CodexInstallation.CodexInstallation)({
        managedDirectory: "unused-managed-installation",
      }),
      Layer.succeed(ServerEnvironment.ServerEnvironmentIdentity, {
        getEnvironmentId: Effect.succeed(COORDINATOR),
      }),
      // No login shell and an empty home: the developer's own agents never reach this host.
      Layer.effect(
        HostProcess.Environment,
        Effect.sync(() => ({ ...process.env, SHELL: "/usr/bin/true" })),
      ),
      Layer.effect(
        HostProcess.HomeDirectory,
        Effect.flatMap(FileSystem.FileSystem, (fs) => fs.makeTempDirectoryScoped()),
      ).pipe(Layer.provide(NodeServices.layer)),
    ),
  ),
);

/** The real sign-in service over the host's registry; threads and sessions are not part of this. */
const authService = ProviderAuthService.makeProviderAuthService.pipe(
  Effect.provide(
    Layer.mergeAll(
      Layer.mock(ProjectionStore.ProjectionStoreV2)({}),
      Layer.mock(ProviderSessionManager.ProviderSessionManagerV2)({}),
    ),
  ),
);

/** Every host runs the agent; only the coordinator is asked how it signs in. */
const cells = (instanceId: ProviderInstanceId, driver: string) =>
  [COORDINATOR, ...OTHERS].map((environmentId) => ({
    environmentId,
    provider: {
      instanceId,
      driver: ProviderDriverKind.make(driver),
      enabled: true,
      installed: true,
      auth: { status: "unauthenticated" },
    } satisfies FleetHostProvider,
  }));

const AGENTS = [
  {
    name: "Claude",
    driver: "claudeAgent",
    method: "claude-setup-token",
    scope: "fleet-replicable",
  },
  { name: "Codex", driver: "codex", method: "chatgpt-device-code", scope: "fleet-brokered" },
  { name: "Grok Build", driver: "cursor", method: "browser", scope: "fleet-replicable" },
  {
    name: "Mistral Vibe",
    driver: "mistral",
    method: "browser-auth-delegated",
    scope: "fleet-replicable",
  },
] as const;

it.effect.each(AGENTS)(
  "$name: the coordinator answers with a sign-in the phone can share",
  (agent) =>
    Effect.gen(function* () {
      const registry = yield* ProviderInstanceRegistry.ProviderInstanceRegistry;
      const instanceId = ProviderInstanceId.make(agent.driver);
      const instance = yield* registry.getInstance(instanceId);
      assert.isDefined(instance?.auth, `${agent.name} has a sign-in on a fleet host`);

      const service = yield* authService;
      const state = Option.getOrThrow(
        yield* Stream.runHead(service.subscribe({ instanceId }, "phone-session")),
      );
      const plan = fleetSignInPlan({
        coordinator: COORDINATOR,
        instanceId,
        methods: state.methods,
        hosts: cells(instanceId, agent.driver),
      });
      assert.strictEqual(plan.kind, "shared");
      if (plan.kind !== "shared") return;
      assert.strictEqual(plan.method.id, agent.method);
      assert.deepStrictEqual(plan.request, {
        kind: "credential.propagate",
        instanceId,
        methodId: agent.method,
        mode: agent.scope,
      });
      assert.deepStrictEqual(plan.targets, [COORDINATOR, ...OTHERS]);
    }).pipe(Effect.provide(layerHost), Effect.scoped),
);

it.effect("an agent with no sign-in is refused by name, which the phone no longer asks for", () =>
  Effect.gen(function* () {
    const service = yield* authService;
    const error = yield* Effect.flip(
      Stream.runHead(
        service.subscribe({ instanceId: ProviderInstanceId.make("opencode") }, "phone-session"),
      ),
    );
    assert.instanceOf(error, ProviderSetupError);
    assert.include(error.detail, 'The opencode agent "opencode" on this host has no sign-in');
  }).pipe(Effect.provide(layerHost), Effect.scoped),
);
