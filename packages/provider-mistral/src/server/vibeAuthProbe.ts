import { resolveSpawnCommand } from "@t3tools/shared/shell";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Deferred from "effect/Deferred";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

import {
  VIBE_AUTH_STATUS_METHOD,
  VIBE_CLIENT_CAPABILITIES_META,
  parseVibeAuthStatus,
  vibeAuthMethodsAdvertised,
  vibeRuntimeEnvironment,
  type VibeAuthStatusReport,
} from "./vibeAuthContract.ts";

export type VibeAuthProbeResult =
  | { readonly ok: true; readonly report: VibeAuthStatusReport; readonly delegated: boolean }
  | { readonly ok: false; readonly detail: string };

const UNREADABLE = "Mistral Vibe did not return a sign-in status.";
const unreadable = { ok: false as const, detail: UNREADABLE };

function rpc(id: number, method: string, params: unknown): string {
  return `${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`;
}

function responseId(line: string): { readonly id: number; readonly body: unknown } | undefined {
  try {
    const parsed: unknown = JSON.parse(line);
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return undefined;
    const record = parsed as {
      readonly id?: unknown;
      readonly result?: unknown;
      readonly error?: unknown;
    };
    return typeof record.id === "number" ? { id: record.id, body: parsed } : undefined;
  } catch {
    return undefined;
  }
}

/**
 * One short `vibe-acp` process: initialize, then `_auth/status`.
 * The child environment never receives `MISTRAL_API_KEY`.
 */
export const probeVibeAuthStatus = Effect.fn("probeVibeAuthStatus")(function* (
  command: string,
  environment: NodeJS.ProcessEnv,
): Effect.fn.Return<VibeAuthProbeResult, never, ChildProcessSpawner.ChildProcessSpawner> {
  const now = yield* Clock.currentTimeMillis;
  const reused = recent.get(command);
  if (reused !== undefined && now < reused.until) return reused.result;
  const result = yield* probe(command, vibeRuntimeEnvironment(environment)).pipe(
    Effect.timeoutOption("12 seconds"),
    Effect.map((answer) => (Option.isSome(answer) ? answer.value : unreadable)),
  );
  recent.set(command, { result, until: now + (result.ok ? REUSE_MS : REUSE_FAILED_MS) });
  return result;
});

/**
 * Every provider refresh (each client that subscribes) would otherwise start Vibe and ask Mistral
 * again, and Mistral rate limits sign-in. An answer is reused for a while; a sign-in or sign-out
 * on this host forgets it.
 */
const REUSE_MS = 5 * 60_000;
const REUSE_FAILED_MS = 60_000;
const recent = new Map<string, { readonly result: VibeAuthProbeResult; readonly until: number }>();

export function forgetVibeAuthStatus(): void {
  recent.clear();
}

const probe = Effect.fn("probeVibeAuthStatus.exchange")(function* (
  command: string,
  environment: NodeJS.ProcessEnv,
): Effect.fn.Return<
  VibeAuthProbeResult,
  never,
  ChildProcessSpawner.ChildProcessSpawner | Scope.Scope
> {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const spawnCommand = yield* resolveSpawnCommand(command, [], { env: environment });
  const child = yield* spawner
    .spawn(
      ChildProcess.make(spawnCommand.command, spawnCommand.args, {
        env: environment,
        extendEnv: false,
        shell: spawnCommand.shell,
        forceKillAfter: "1 second",
        stdin: { stream: "pipe", endOnDone: false },
      }),
    )
    .pipe(Effect.orElseSucceed(() => null));
  if (child === null) return unreadable;
  yield* Effect.addFinalizer(() => child.kill({ forceKillAfter: "1 second" }).pipe(Effect.ignore));

  const responses = new Map<number, unknown>();
  const arrivals = yield* Queue.unbounded<number>();
  const ended = yield* Deferred.make<void>();
  yield* child.stdout.pipe(
    Stream.decodeText(),
    Stream.splitLines,
    Stream.runForEach((line) =>
      Effect.gen(function* () {
        const message = responseId(line);
        if (!message) return;
        responses.set(message.id, message.body);
        yield* Queue.offer(arrivals, message.id);
      }),
    ),
    Effect.ensuring(Deferred.succeed(ended, undefined).pipe(Effect.ignore)),
    Effect.forkScoped,
    Effect.ignore,
  );

  const write = (payload: string) =>
    Stream.encodeText(Stream.make(payload)).pipe(Stream.run(child.stdin), Effect.ignore);
  const awaitId = Effect.fn("probeVibeAuthStatus.awaitId")(function* (id: number) {
    while (!responses.has(id)) {
      const next = yield* Effect.raceFirst(
        Queue.take(arrivals).pipe(Effect.as("line" as const)),
        Deferred.await(ended).pipe(Effect.as("end" as const)),
      );
      if (next === "end" && !responses.has(id)) return false;
    }
    return true;
  });

  yield* write(
    rpc(1, "initialize", {
      protocolVersion: 1,
      clientInfo: { name: "t3-code", version: "0.0.0" },
      clientCapabilities: {
        fs: { readTextFile: false, writeTextFile: false },
        terminal: false,
        _meta: VIBE_CLIENT_CAPABILITIES_META,
      },
    }),
  );
  if (!(yield* awaitId(1))) return unreadable;
  const delegated = vibeAuthMethodsAdvertised(responses.get(1));
  yield* write(rpc(2, VIBE_AUTH_STATUS_METHOD, {}));
  if (!(yield* awaitId(2))) return unreadable;
  const report = parseVibeAuthStatus(responses.get(2));
  if (!report) return unreadable;
  return { ok: true, report, delegated };
}, Effect.scoped);
