import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  ClaudeSettings,
  MessageId,
  NodeId,
  ProjectId,
  ProviderInstanceId,
  ProviderSessionId,
  RunAttemptId,
  RunId,
  ThreadId,
  type ModelSelection,
  type OrchestrationV2AppThread,
  type OrchestrationV2ProviderThread,
} from "@t3tools/contracts";
import * as BurnRoutes from "@t3tools/provider-core/server/burnRoutes";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import * as ClaudeAdapterV2 from "../orchestration-v2/Adapters/ClaudeAdapterV2.ts";

const DEFAULT_CLAUDE_SETTINGS = Schema.decodeSync(ClaudeSettings)({});
const runtimePolicy = ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
  runtimeMode: "full-access",
  interactionMode: "default",
  cwd: "/workspace",
});

const appThread = (
  threadId: ThreadId,
  providerThread: OrchestrationV2ProviderThread,
  modelSelection: ModelSelection,
  now: DateTime.Utc,
): OrchestrationV2AppThread => ({
  createdBy: "user",
  creationSource: "web",
  id: threadId,
  projectId: ProjectId.make(`project-${threadId}`),
  title: "Route test",
  providerInstanceId: modelSelection.instanceId,
  modelSelection,
  runtimeMode: "full-access",
  interactionMode: "default",
  branch: null,
  worktreePath: null,
  activeProviderThreadId: providerThread.id,
  lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: threadId },
  forkedFrom: null,
  createdAt: now,
  updatedAt: now,
  archivedAt: null,
  settledOverride: null,
  settledAt: null,
  lastVisitedAt: null,
  deletedAt: null,
});

const fixtureResolver = Layer.succeed(
  BurnRoutes.BurnRouteResolver,
  BurnRoutes.BurnRouteResolver.of({
    resolveRoute: (request) =>
      Effect.succeed(
        request.routeId === "included-api"
          ? { envOverlay: { ANTHROPIC_API_KEY: "sk-ant-api03-route-fixture" }, strip: [] }
          : { envOverlay: {}, strip: ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN"] },
      ),
  }),
);

it.effect("spawns an included-API thread with the route's key and a plan thread with none", () =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const resolver = yield* BurnRoutes.BurnRouteResolver;
    const spawned: Array<Record<string, string | undefined>> = [];
    const adapter = yield* ClaudeAdapterV2.makeClaudeAdapterV2({
      instanceId: ClaudeAdapterV2.CLAUDE_DEFAULT_INSTANCE_ID,
      settings: DEFAULT_CLAUDE_SETTINGS,
      environment: { PATH: "/usr/bin", ANTHROPIC_API_KEY: "sk-ambient-must-not-reach-plan" },
      attachmentsDir: yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-claude-routes-" }),
      fileSystem,
      path: yield* Path.Path,
      random: yield* SecureRandom.SecureRandom,
      idAllocator: yield* IdAllocator.IdAllocatorV2,
      resolveRoute: (routeId, threadId) =>
        resolver.resolveRoute({
          instanceId: ClaudeAdapterV2.CLAUDE_DEFAULT_INSTANCE_ID,
          routeId,
          threadId,
          environment: [],
        }),
      queryRunner: {
        allocateSessionId: Effect.succeed("native-thread-claude-routes"),
        open: (input) =>
          Effect.sync(() => {
            spawned.push({ ...input.options.env });
            return {
              messages: Stream.never,
              offer: () => Effect.void,
              setModel: () => Effect.void,
              applyFlagSettings: () => Effect.void,
              setPermissionMode: () => Effect.void,
              renameSession: () => Effect.void,
              backgroundTasks: () => Effect.succeed(false),
              mcpServerStatus: Effect.succeed([]),
              readMcpResource: () => Effect.die("unexpected MCP resource read"),
              callMcpTool: () => Effect.die("unexpected MCP tool call"),
              mcpAuthenticate: () => Effect.die("unexpected MCP sign-in"),
              mcpSubmitOAuthCallbackUrl: () => Effect.die("unexpected MCP sign-in"),
              reconnectMcpServer: () => Effect.die("unexpected MCP reconnect"),
              listPermissionRules: Effect.die("unexpected permission rules read"),
              stopTask: () => Effect.void,
              interrupt: Effect.void,
              close: Effect.void,
            };
          }),
        forkSession: () => Effect.die("unused"),
        subagentLaunchToolUseId: () => Effect.succeed(null),
        subagentModel: () => Effect.succeed(null),
        assertComplete: Effect.void,
      },
    });
    const now = yield* DateTime.now;
    for (const routeId of ["included-api", "plan"]) {
      const threadId = ThreadId.make(`thread-claude-route-${routeId}`);
      const modelSelection: ModelSelection = {
        instanceId: ProviderInstanceId.make(ClaudeAdapterV2.CLAUDE_PROVIDER),
        model: "claude-sonnet-4-6",
        routeId,
      };
      const runtime = yield* adapter.openSession({
        threadId,
        providerSessionId: ProviderSessionId.make(`provider-session-claude-route-${routeId}`),
        modelSelection,
        runtimePolicy,
      });
      const providerThread = yield* runtime.ensureThread({
        threadId,
        modelSelection,
        runtimePolicy,
      });
      const attemptId = RunAttemptId.make(`attempt-claude-route-${routeId}`);
      yield* runtime.startTurn({
        appThread: appThread(threadId, providerThread, modelSelection, now),
        threadId,
        runId: RunId.make(`run-${attemptId}`),
        runOrdinal: 1,
        providerTurnOrdinal: 1,
        attemptId,
        rootNodeId: NodeId.make(`node-${attemptId}`),
        providerThread,
        message: {
          createdBy: "user",
          creationSource: "web",
          messageId: MessageId.make(`message-${attemptId}`),
          text: "Hello.",
          attachments: [],
        },
        modelSelection,
        runtimePolicy,
      });
    }
    assert.equal(spawned.length, 2);
    assert.equal(spawned[0]?.ANTHROPIC_API_KEY, "sk-ant-api03-route-fixture");
    assert.isUndefined(spawned[1]?.ANTHROPIC_API_KEY);
    assert.equal(spawned[1]?.PATH, "/usr/bin");
  }).pipe(
    Effect.provide(
      Layer.mergeAll(
        IdAllocator.layer,
        McpProviderSessions.layer,
        NodeServices.layer,
        NodeCrypto.layer,
        fixtureResolver,
      ),
    ),
  ),
);
