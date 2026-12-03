import type {
  OrchestrationV2DomainEvent,
  OrchestratorMcpRequestSecretInput,
  ThreadId,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";

import * as ServerConfig from "../config.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import { forkParked } from "../serverActivation.ts";
import { REPAIR_FACTS_CONTEXT_KIND } from "./repairPacket.ts";
import { refuseRepairSecretRequest } from "./repairSecretPolicy.ts";

/**
 * Which threads run a repair. Only server-observed events mark a thread: its first user message
 * carried a packet this host prepared, or its parent, root or delegating thread is a repair thread.
 * Marks only ever add restrictions, so nothing an agent sends can lift one.
 */
export class RepairThreads extends Context.Service<
  RepairThreads,
  {
    readonly isRepairThread: (threadId: ThreadId) => Effect.Effect<boolean>;
    readonly observe: (event: OrchestrationV2DomainEvent) => Effect.Effect<void>;
    /** `request_secret`'s check: the refusal for a repair thread's request, else undefined. */
    readonly refuseSecretRequest: (
      threadId: ThreadId | undefined,
      input: OrchestratorMcpRequestSecretInput,
    ) => Effect.Effect<string | undefined>;
  }
>()("t3/repair/RepairThreads") {}

const PACKET_CONTEXT_ID = new RegExp(`^${REPAIR_FACTS_CONTEXT_KIND}-([0-9a-f]{32})$`);

/** The packet a message's context names, if any. */
export function packetIdOf(event: OrchestrationV2DomainEvent): string | undefined {
  if (event.type !== "message.updated" || event.payload.role !== "user") return undefined;
  for (const record of event.payload.context?.records ?? []) {
    if (record.kind !== REPAIR_FACTS_CONTEXT_KIND) continue;
    const match = PACKET_CONTEXT_ID.exec(record.contextId);
    if (match) return match[1];
  }
  return undefined;
}

/** Threads whose repair restrictions a new thread inherits. */
export function ancestorsOf(event: OrchestrationV2DomainEvent): ReadonlyArray<ThreadId> {
  if (event.type !== "thread.created") return [];
  const thread = event.payload;
  return [
    thread.lineage.parentThreadId,
    thread.lineage.rootThreadId,
    thread.delegatedFrom?.threadId,
  ].filter((id): id is ThreadId => id !== null && id !== undefined && id !== thread.id);
}

export const make = Effect.fn("RepairThreads.make")(function* (
  options: {
    /** Origins a repair thread may link to; none until the installation declares them. */
    readonly allowedSecretOrigins?: ReadonlySet<string>;
  } = {},
) {
  const allowedOrigins = options.allowedSecretOrigins ?? new Set<string>();
  const config = yield* ServerConfig.ServerConfig;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const repairDir = path.join(config.baseDir, "repair");
  const markers = path.join(repairDir, "threads");
  const loaded = yield* fs.readDirectory(markers).pipe(Effect.orElseSucceed(() => []));
  const known = yield* Ref.make(new Set<string>(loaded));

  const mark = Effect.fn("RepairThreads.mark")(function* (threadId: ThreadId, packetId: string) {
    if ((yield* Ref.get(known)).has(threadId)) return;
    yield* Ref.update(known, (set) => new Set(set).add(threadId));
    // The in-memory mark holds even if the marker cannot be written; it only restricts.
    yield* fs
      .makeDirectory(markers, { recursive: true, mode: 0o700 })
      .pipe(
        Effect.andThen(
          fs.writeFileString(path.join(markers, threadId), `${packetId}\n`, { mode: 0o600 }),
        ),
        Effect.ignore,
      );
  });

  const isRepairThread = (threadId: ThreadId) =>
    Ref.get(known).pipe(Effect.map((set) => set.has(threadId)));

  const observe = Effect.fn("RepairThreads.observe")(function* (event: OrchestrationV2DomainEvent) {
    const packetId = packetIdOf(event);
    if (packetId !== undefined) {
      if (
        yield* fs.exists(path.join(repairDir, packetId)).pipe(Effect.orElseSucceed(() => false))
      ) {
        yield* mark(event.threadId, packetId);
      }
      return;
    }
    if (event.type !== "thread.created") return;
    const set = yield* Ref.get(known);
    const inherited = ancestorsOf(event).find((id) => set.has(id));
    if (inherited !== undefined) yield* mark(event.payload.id, `inherited:${inherited}`);
  });

  const refuseSecretRequest = Effect.fn("RepairThreads.refuseSecretRequest")(function* (
    threadId: ThreadId | undefined,
    input: OrchestratorMcpRequestSecretInput,
  ) {
    if (threadId === undefined || !(yield* isRepairThread(threadId))) return undefined;
    return refuseRepairSecretRequest(input, { allowedOrigins });
  });

  return RepairThreads.of({ isRepairThread, observe, refuseSecretRequest });
});

export const layer = Layer.effect(RepairThreads, make());

/** Feeds every domain event to the registry, so new repair threads and their children get marked. */
export const layerObserver = Layer.effectDiscard(
  Effect.gen(function* () {
    const threads = yield* RepairThreads;
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    yield* forkParked(Stream.runForEach(orchestrator.streamDomainEvents, threads.observe));
  }),
);
