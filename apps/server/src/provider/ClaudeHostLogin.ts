import { ProviderInstanceId, ProviderSetupError } from "@t3tools/contracts";
import {
  spawnAndCollect,
  type ServerProviderDraft,
} from "@t3tools/provider-core/server/snapshotProbe";
import type { ProviderAuthFlowContext } from "@t3tools/provider-core/server/providerAuthFlow";
import { claudeBrowserSignInUrl } from "@t3tools/shared/subscriptionAccounts";
import { plainTerminalText, terminalLinks } from "@t3tools/shared/terminalLinks";
import * as Context from "effect/Context";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

import { NodePtyModuleLoaderRef } from "../terminal/NodePtyAdapter.ts";

type ProcessSpawner = Context.Service.Shape<typeof ChildProcessSpawner.ChildProcessSpawner>;

const PASTE_PROMPT = "Paste code here if prompted";
const SECRET_ENV = [
  "ANTHROPIC_API_KEY",
  "ANTHROPIC_AUTH_TOKEN",
  "CLAUDE_CODE_OAUTH_TOKEN",
] as const;

export type ClaudeAuthKind = "subscription" | "api-key" | "none";

export interface ClaudeLoginEvent {
  readonly url?: string;
  readonly codePrompt: boolean;
  readonly success: boolean;
  readonly interrupted: boolean;
  readonly expired: boolean;
  readonly wrongCode: boolean;
}

export interface ClaudeLoginObservation {
  readonly pending: string;
  readonly urlFound: boolean;
  readonly prompted: boolean;
  readonly event?: ClaudeLoginEvent;
}

export interface ClaudeHostLoginSession {
  readonly observations: Stream.Stream<ClaudeLoginEvent, ProviderSetupError>;
  readonly write: (data: string) => Effect.Effect<void, ProviderSetupError>;
  readonly stop: Effect.Effect<void>;
}

export interface ClaudeHostLoginConnection {
  readonly begin: Effect.Effect<ClaudeHostLoginSession, ProviderSetupError, Scope.Scope>;
  readonly readStatus: Effect.Effect<ClaudeAuthKind, ProviderSetupError>;
}

const setupError = (instanceId: ProviderInstanceId, detail: string) =>
  new ProviderSetupError({ instanceId, operation: "start", detail });

const subscriptionMissing = (instanceId: ProviderInstanceId) =>
  setupError(instanceId, "The selected host did not report a Claude subscription after sign-in.");

/**
 * Native Claude hosts can start `claude auth login`. An API key, Bedrock,
 * custom endpoint, or env-var credential stays off this control, and this
 * control does not sign the host out.
 */
export function offerClaudeHostLogin(
  draft: ServerProviderDraft,
  options?: { readonly canLogout?: boolean },
): ServerProviderDraft {
  const type = draft.auth.type;
  if (
    !draft.installed ||
    type === "apiKey" ||
    type === "bedrock" ||
    type === "customEndpoint" ||
    type === "env_var"
  ) {
    return draft;
  }
  return {
    ...draft,
    setup: { canAuthenticate: true, canInstall: draft.setup?.canInstall ?? false },
    auth: {
      ...draft.auth,
      canLogout: (options?.canLogout ?? false) && draft.auth.status === "authenticated",
    },
  };
}

/** Copy the host environment and drop credentials that would skip subscription login. */
export function claudeLoginEnvironment(
  environment: NodeJS.ProcessEnv,
  configDir: string,
): NodeJS.ProcessEnv {
  const next: NodeJS.ProcessEnv = { ...environment, CLAUDE_CONFIG_DIR: configDir, BROWSER: "true" };
  for (const key of SECRET_ENV) delete next[key];
  return next;
}

export function classifyClaudeAuthStatus(value: unknown): ClaudeAuthKind {
  if (!value || typeof value !== "object") return "none";
  const record = value as Record<string, unknown>;
  const method = typeof record.authMethod === "string" ? record.authMethod : "";
  const provider = typeof record.apiProvider === "string" ? record.apiProvider : "";
  const normalized = method.toLowerCase().replace(/[\s_-]+/g, "");
  if (
    normalized === "apikey" ||
    normalized === "anthropicapikey" ||
    normalized === "anthropicauthtoken" ||
    provider === "bedrock" ||
    provider === "vertex" ||
    provider === "foundry"
  ) {
    return "api-key";
  }
  return record.loggedIn === true ? "subscription" : "none";
}

/**
 * Read one chunk of Claude Code login output. The returned event carries the
 * first-party page and phase flags only. Pending text stays on the host so a
 * one-time code in the scrollback is not published.
 */
export function observeClaudeLoginChunk(input: {
  readonly pending: string;
  readonly chunk: string;
  readonly urlFound: boolean;
  readonly prompted: boolean;
}): ClaudeLoginObservation {
  // Pending output stays raw, so an escape sequence split across chunks still parses whole.
  const raw = input.prompted ? input.chunk : `${input.pending}${input.chunk}`.slice(-8192);
  const combined = plainTerminalText(raw);
  let url: string | undefined;
  if (!input.urlFound) {
    // The OSC 8 target first; a link still arriving at the end of the output waits for more.
    for (const link of terminalLinks(raw)) {
      const candidate = claudeBrowserSignInUrl(link);
      if (candidate) {
        url = candidate;
        break;
      }
    }
  }
  const urlFound = input.urlFound || url !== undefined;
  const codePrompt = /paste code here if prompted/i.test(combined);
  const prompted = input.prompted || (codePrompt && urlFound);
  const event: ClaudeLoginEvent = {
    ...(url ? { url } : {}),
    codePrompt: codePrompt && urlFound,
    success: /login successful/i.test(combined),
    interrupted: /login interrupted/i.test(combined),
    expired: /sign-in code expired/i.test(combined),
    // 2.1.332–2.1.335: "OAuth error: That code wasn't accepted. … Press Enter to retry".
    wrongCode: /that code (was (wrong|invalid)|wasn't accepted)/i.test(combined),
  };
  const visible =
    event.url !== undefined ||
    event.codePrompt ||
    event.success ||
    event.interrupted ||
    event.expired ||
    event.wrongCode;
  // A refused code: Enter makes Claude print a new page and ask again, so look for both anew.
  if (event.wrongCode) return { pending: "", urlFound: false, prompted: false, event };
  return {
    pending: prompted ? "" : urlFound ? raw.slice(-256) : raw,
    urlFound,
    prompted,
    ...(visible ? { event } : {}),
  };
}

const finishFromStatus = (
  instanceId: ProviderInstanceId,
  kind: ClaudeAuthKind,
  verifying: Effect.Effect<void>,
) => {
  if (kind === "subscription") return verifying.pipe(Effect.as(true));
  if (kind === "api-key") return Effect.fail(subscriptionMissing(instanceId));
  return Effect.succeed(false);
};

export const CLAUDE_WRONG_CODE =
  "That code didn't work. Paste it again or open the sign-in page for a new one.";
export const CLAUDE_CODE_SILENT = "Claude did not answer the code. Try again.";
/** How long the CLI may stay silent after a code before the phone is told. */
export const CLAUDE_CODE_ANSWER_MS = 30_000;
// Ink reads a chunk that ends in Enter as typed text; Enter on its own submits it.
const CODE_SUBMIT_GAP = "150 millis";

/**
 * Ask for the code Claude's page shows. Clients that render `code` get a field; older ones get the
 * prompt as terminal output. Either answer is typed into the same host prompt. A code is typed,
 * then submitted with Enter on its own, and the phone reads "Checking the code…" until Claude
 * answers (`onSubmitted`).
 */
export const publishClaudeCodePrompt = (
  context: ProviderAuthFlowContext,
  page: string,
  write: (data: string) => Effect.Effect<void, ProviderSetupError>,
  onSubmitted: Effect.Effect<void> = Effect.void,
  message?: string,
) =>
  context.interactionKinds?.includes("code")
    ? context.setInteraction(
        { type: "code", id: context.flowId, url: page, label: "Code from the Claude sign-in page" },
        (response) =>
          response.type === "code"
            ? write(response.value.trim()).pipe(
                Effect.andThen(Effect.sleep(CODE_SUBMIT_GAP)),
                Effect.andThen(write("\r")),
                Effect.andThen(context.checking("Checking code…")),
                Effect.andThen(onSubmitted),
              )
            : Effect.void,
        undefined,
        message,
      )
    : context.setInteraction(
        { type: "terminal", id: context.flowId, output: `${page}\n${PASTE_PROMPT}` },
        (response) => (response.type === "terminal" ? write(response.data) : Effect.void),
      );

export const publishClaudeSignInPage = (context: ProviderAuthFlowContext, url: string) =>
  context.setInteraction({
    type: "browser",
    id: context.flowId,
    url,
    requiresConsent: false,
    acceptsCallback: false,
  });

export const runClaudeHostLogin = Effect.fn("runClaudeHostLogin")(function* (
  instanceId: ProviderInstanceId,
  connection: ClaudeHostLoginConnection,
  context: ProviderAuthFlowContext,
  options?: { readonly statusPollMs?: number },
) {
  const session = yield* connection.begin;
  yield* Effect.addFinalizer(() => Effect.uninterruptible(session.stop.pipe(Effect.ignore)));
  const pollMs = options?.statusPollMs ?? 1000;
  const notices = yield* Queue.unbounded<ClaudeLoginEvent | "poll" | "closed">();
  let page: string | undefined;
  let submittedAt: number | undefined;
  let rejected = false;

  yield* session.observations.pipe(
    Stream.runForEach((event) => Queue.offer(notices, event).pipe(Effect.asVoid)),
    Effect.andThen(Queue.offer(notices, "closed").pipe(Effect.asVoid)),
    Effect.forkScoped,
  );
  yield* Effect.forever(
    Effect.sleep(pollMs).pipe(Effect.andThen(Queue.offer(notices, "poll").pipe(Effect.asVoid))),
  ).pipe(Effect.forkScoped);

  while (true) {
    const notice = yield* Queue.take(notices);
    if (
      submittedAt !== undefined &&
      (yield* Clock.currentTimeMillis) - submittedAt > CLAUDE_CODE_ANSWER_MS
    )
      return yield* setupError(instanceId, CLAUDE_CODE_SILENT);
    if (notice === "poll") {
      if (yield* finishFromStatus(instanceId, yield* connection.readStatus, context.verifying))
        return;
      continue;
    }
    if (notice === "closed") {
      if (yield* finishFromStatus(instanceId, yield* connection.readStatus, context.verifying))
        return;
      return yield* subscriptionMissing(instanceId);
    }
    if (notice.interrupted) return yield* setupError(instanceId, "Sign-in cancelled.");
    if (notice.expired) return yield* setupError(instanceId, "Sign-in expired. Start again.");
    if (notice.url !== undefined && notice.url !== page) {
      const first = page === undefined;
      page = notice.url;
      if (first) yield* publishClaudeSignInPage(context, notice.url);
    }
    if (notice.wrongCode && submittedAt !== undefined) {
      // "Press Enter to retry": Claude prints a new page and asks for a code again.
      submittedAt = undefined;
      rejected = true;
      yield* session.write("\r");
      continue;
    }
    if (notice.codePrompt && page && submittedAt === undefined)
      yield* publishClaudeCodePrompt(
        context,
        page,
        session.write,
        Clock.currentTimeMillis.pipe(Effect.map((now) => (submittedAt = now))),
        rejected ? CLAUDE_WRONG_CODE : undefined,
      );
    if (notice.success) {
      if (yield* finishFromStatus(instanceId, yield* connection.readStatus, context.verifying))
        return;
      return yield* subscriptionMissing(instanceId);
    }
  }
});

const definedEnv = (environment: NodeJS.ProcessEnv): Record<string, string> => {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(environment)) {
    if (value !== undefined) env[key] = value;
  }
  return env;
};

export const readClaudeAuthStatus = (input: {
  readonly binaryPath: string;
  readonly cwd: string;
  readonly environment: NodeJS.ProcessEnv;
}) =>
  spawnAndCollect(
    input.binaryPath,
    ChildProcess.make(input.binaryPath, ["auth", "status", "--json"], {
      cwd: input.cwd,
      env: input.environment,
      extendEnv: false,
    }),
    { maxStdoutBytes: 8192 },
  ).pipe(
    Effect.map((result) => {
      try {
        return classifyClaudeAuthStatus(JSON.parse(result.stdout));
      } catch {
        return "none" as const;
      }
    }),
    Effect.orElseSucceed(() => "none" as const),
  );

/**
 * Run unmodified `claude <args>` in a pty on this host. Every chunk goes to `onChunk` on the host;
 * callers publish only what their observer extracts. Keystrokes are written to the same process.
 */
export const spawnClaudeCliPty = Effect.fn("spawnClaudeCliPty")(function* (input: {
  readonly instanceId: ProviderInstanceId;
  readonly binaryPath: string;
  readonly args: ReadonlyArray<string>;
  /** Wide enough that a printed token is never wrapped. */
  readonly cols: number;
  readonly cwd: string;
  readonly environment: NodeJS.ProcessEnv;
  readonly onChunk: (chunk: string) => Effect.Effect<void>;
  readonly onExit: Effect.Effect<void>;
}) {
  const loadNodePty = yield* NodePtyModuleLoaderRef;
  const nodePty = yield* Effect.tryPromise({
    try: () => loadNodePty(),
    catch: () => setupError(input.instanceId, "Claude Code could not start sign-in on this host."),
  });
  const pty = yield* Effect.try({
    try: () =>
      nodePty.spawn(input.binaryPath, [...input.args], {
        name: "xterm-256color",
        cols: input.cols,
        rows: 30,
        cwd: input.cwd,
        env: definedEnv(input.environment),
      }),
    catch: () => setupError(input.instanceId, "Claude Code could not start sign-in on this host."),
  });
  const stop = Effect.sync(() => {
    try {
      pty.kill();
    } catch {
      // The process has already exited.
    }
  });
  yield* Effect.addFinalizer(() => Effect.uninterruptible(stop));
  const runtime = yield* Effect.context<never>();
  const fork = (effect: Effect.Effect<void>) => Effect.runForkWith(runtime)(effect);
  pty.onData((chunk) => {
    fork(input.onChunk(chunk));
  });
  pty.onExit(() => {
    fork(input.onExit);
  });
  return {
    write: (data: string) =>
      Effect.try({
        try: () => {
          pty.write(data);
        },
        catch: () =>
          setupError(input.instanceId, "Claude Code could not accept the sign-in response."),
      }),
    stop,
  };
});

/**
 * Start unmodified `claude auth login --claudeai` on this host. Output is
 * reduced to a page URL and phase flags. Keystrokes are written to that
 * process and are not copied into the published sign-in state.
 */
export function makeClaudeHostLoginConnection(input: {
  readonly instanceId: ProviderInstanceId;
  readonly binaryPath: string;
  readonly configDir: string;
  readonly cwd: string;
  readonly environment: NodeJS.ProcessEnv;
  readonly spawner: ProcessSpawner;
}): ClaudeHostLoginConnection {
  const environment = claudeLoginEnvironment(input.environment, input.configDir);
  return {
    begin: Effect.gen(function* () {
      const notices = yield* Queue.unbounded<ClaudeLoginEvent>();
      let observer = { pending: "", urlFound: false, prompted: false };
      const pty = yield* spawnClaudeCliPty({
        instanceId: input.instanceId,
        binaryPath: input.binaryPath,
        args: ["auth", "login", "--claudeai"],
        cols: 100,
        cwd: input.cwd,
        environment,
        onChunk: (chunk) =>
          Effect.suspend(() => {
            const next = observeClaudeLoginChunk({ ...observer, chunk });
            observer = { pending: next.pending, urlFound: next.urlFound, prompted: next.prompted };
            return next.event ? Queue.offer(notices, next.event).pipe(Effect.asVoid) : Effect.void;
          }),
        onExit: Queue.shutdown(notices).pipe(Effect.asVoid),
      });
      return {
        observations: Stream.fromQueue(notices),
        write: pty.write,
        stop: pty.stop,
      } satisfies ClaudeHostLoginSession;
    }),
    readStatus: readClaudeAuthStatus({
      binaryPath: input.binaryPath,
      cwd: input.cwd,
      environment,
    }).pipe(
      Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, input.spawner),
      Effect.orElseSucceed(() => "none" as const),
    ),
  };
}

/** Sign this host's own Claude Code login out with `claude auth logout`, then confirm it. */
export const runClaudeAuthLogout = Effect.fn("runClaudeAuthLogout")(function* (input: {
  readonly instanceId: ProviderInstanceId;
  readonly binaryPath: string;
  readonly configDir: string;
  readonly cwd: string;
  readonly environment: NodeJS.ProcessEnv;
  readonly spawner: ProcessSpawner;
}) {
  const environment = claudeLoginEnvironment(input.environment, input.configDir);
  const failed = new ProviderSetupError({
    instanceId: input.instanceId,
    operation: "logout",
    detail: "Claude Code could not sign this host out. Try again.",
  });
  yield* spawnAndCollect(
    input.binaryPath,
    ChildProcess.make(input.binaryPath, ["auth", "logout"], {
      cwd: input.cwd,
      env: environment,
      extendEnv: false,
    }),
    { maxStdoutBytes: 8192 },
  ).pipe(
    Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, input.spawner),
    Effect.mapError(() => failed),
  );
  const status = yield* readClaudeAuthStatus({
    binaryPath: input.binaryPath,
    cwd: input.cwd,
    environment,
  }).pipe(Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, input.spawner));
  if (status === "subscription") return yield* failed;
});
