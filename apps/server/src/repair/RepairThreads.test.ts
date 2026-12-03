import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  ComposerContextId,
  OrchestrationV2DomainEvent,
  ProviderDriverKind,
  ThreadId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import * as ServerConfig from "../config.ts";
import { REPAIR_FACTS_CONTEXT_KIND } from "./repairPacket.ts";
import * as RepairThreads from "./RepairThreads.ts";

const PACKET = "0123456789abcdef0123456789abcdef";
const repairThread = ThreadId.make("thread-repair");
const childThread = ThreadId.make("thread-child");
const otherThread = ThreadId.make("thread-other");

const userMessage = (threadId: ThreadId, packetId: string) =>
  ({
    type: "message.updated",
    threadId,
    payload: {
      threadId,
      role: "user",
      context: {
        version: 1,
        records: [
          {
            version: 1,
            kind: REPAIR_FACTS_CONTEXT_KIND,
            contextId: ComposerContextId.make(`${REPAIR_FACTS_CONTEXT_KIND}-${packetId}`),
            label: "Repair facts (untrusted host data)",
            payload: {},
          },
        ],
      },
    },
  }) as unknown as OrchestrationV2DomainEvent;

const threadCreated = (id: ThreadId, parentThreadId: ThreadId | null) =>
  ({
    type: "thread.created",
    threadId: id,
    payload: {
      id,
      driver: ProviderDriverKind.make("codex"),
      lineage: {
        parentThreadId,
        relationshipToParent: parentThreadId === null ? null : "subagent",
        rootThreadId: parentThreadId ?? id,
      },
    },
  }) as unknown as OrchestrationV2DomainEvent;

const TestLayer = ServerConfig.layerTest(process.cwd(), { prefix: "t3-repair-threads-" }).pipe(
  Layer.provideMerge(NodeServices.layer),
);

it.layer(TestLayer)("RepairThreads", (it) => {
  it.effect("marks a thread that received this host's packet, and its children", () =>
    Effect.gen(function* () {
      const config = yield* ServerConfig.ServerConfig;
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      yield* fs.makeDirectory(path.join(config.baseDir, "repair", PACKET), { recursive: true });

      const threads = yield* RepairThreads.make();
      yield* threads.observe(userMessage(otherThread, "ffffffffffffffffffffffffffffffff"));
      assert.isFalse(yield* threads.isRepairThread(otherThread));

      yield* threads.observe(userMessage(repairThread, PACKET));
      assert.isTrue(yield* threads.isRepairThread(repairThread));
      yield* threads.observe(threadCreated(childThread, repairThread));
      assert.isTrue(yield* threads.isRepairThread(childThread));
      yield* threads.observe(threadCreated(ThreadId.make("thread-unrelated"), null));
      assert.isFalse(yield* threads.isRepairThread(ThreadId.make("thread-unrelated")));

      // request_secret with delivery "file" is refused in the repair thread and its child only.
      const fileRequest = { label: "Key", reason: "For the provider.", delivery: "file" } as const;
      assert.isDefined(yield* threads.refuseSecretRequest(repairThread, fileRequest));
      assert.isDefined(yield* threads.refuseSecretRequest(childThread, fileRequest));
      assert.isUndefined(yield* threads.refuseSecretRequest(otherThread, fileRequest));
      assert.isUndefined(yield* threads.refuseSecretRequest(undefined, fileRequest));

      // Marks survive a restart.
      const restarted = yield* RepairThreads.make();
      assert.isTrue(yield* restarted.isRepairThread(childThread));
    }),
  );
});
