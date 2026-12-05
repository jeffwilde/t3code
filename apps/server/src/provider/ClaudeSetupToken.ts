import {
  ProviderDriverKind,
  ProviderSetupError,
  type ProviderInstanceId,
  type ProviderInstanceEnvironment,
} from "@t3tools/contracts";
import type { ProviderAuthFlowContext } from "@t3tools/provider-core/server/providerAuthFlow";
import * as Clock from "effect/Clock";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import * as Redacted from "effect/Redacted";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";

import type { ServerSettingsService } from "../serverSettings.ts";
import {
  claudeLoginEnvironment,
  observeClaudeLoginChunk,
  CLAUDE_CODE_ANSWER_MS,
  CLAUDE_CODE_SILENT,
  CLAUDE_WRONG_CODE,
  publishClaudeCodePrompt,
  publishClaudeSignInPage,
  spawnClaudeCliPty,
  type ClaudeLoginEvent,
} from "./ClaudeHostLogin.ts";
import { plainTerminalText } from "@t3tools/shared/terminalLinks";

export const CLAUDE_SETUP_TOKEN_METHOD_ID = "claude-setup-token";
/** Where a provider instance keeps its long-lived Claude sign-in. */
export const CLAUDE_OAUTH_TOKEN_ENV = "CLAUDE_CODE_OAUTH_TOKEN";

const CLAUDE_DRIVER = ProviderDriverKind.make("claudeAgent");
const TOKEN = /sk-ant-oat\d{2}-[A-Za-z0-9_-]{16,}(?=[^A-Za-z0-9_-])/;
const REFUSED = /long-lived Claude\.ai subscription token, which this [^.]{0,80}does not permit/i;
// Ink wraps at the terminal width; the token must arrive on one line.
const SETUP_TOKEN_COLUMNS = 400;
const TAIL_CHARS = 8192;

export interface ClaudeSetupTokenEvent {
  readonly login?: ClaudeLoginEvent;
  readonly token?: Redacted.Redacted<string>;
  readonly refused?: boolean;
}

export interface ClaudeSetupTokenObservation {
  readonly login: {
    readonly pending: string;
    readonly urlFound: boolean;
    readonly prompted: boolean;
  };
  /** Recent output kept on the host until the token is complete; never published. */
  readonly tail: string;
  readonly event?: ClaudeSetupTokenEvent;
}

export const initialClaudeSetupTokenObservation: ClaudeSetupTokenObservation = {
  login: { pending: "", urlFound: false, prompted: false },
  tail: "",
};

/** Read one chunk of `claude setup-token` output. The token stays in host memory as a Redacted. */
export function observeClaudeSetupTokenChunk(
  previous: ClaudeSetupTokenObservation,
  chunk: string,
): ClaudeSetupTokenObservation {
  const login = observeClaudeLoginChunk({ ...previous.login, chunk });
  const tail = `${previous.tail}${plainTerminalText(chunk)}`.slice(-TAIL_CHARS);
  const token = TOKEN.exec(tail)?.[0];
  const refused = REFUSED.test(tail);
  const event: ClaudeSetupTokenEvent | undefined =
    login.event || token || refused
      ? {
          ...(login.event ? { login: login.event } : {}),
          ...(token ? { token: Redacted.make(token) } : {}),
          ...(refused ? { refused } : {}),
        }
      : undefined;
  return {
    login: { pending: login.pending, urlFound: login.urlFound, prompted: login.prompted },
    tail: token ? "" : tail,
    ...(event ? { event } : {}),
  };
}

export interface ClaudeSetupTokenSession {
  readonly observations: Stream.Stream<ClaudeSetupTokenEvent, ProviderSetupError>;
  readonly write: (data: string) => Effect.Effect<void, ProviderSetupError>;
  readonly stop: Effect.Effect<void>;
}

export interface ClaudeSetupTokenConnection {
  readonly begin: Effect.Effect<ClaudeSetupTokenSession, ProviderSetupError, Scope.Scope>;
}

const failure = (instanceId: ProviderInstanceId, detail: string) =>
  new ProviderSetupError({ instanceId, operation: "start", detail });

/**
 * Run `claude setup-token` as a split sign-in: the page opens on the user's device, the code they
 * see comes back to this host's prompt, and the printed long-lived token never leaves the host.
 */
export const runClaudeSetupToken = Effect.fn("runClaudeSetupToken")(function* (
  instanceId: ProviderInstanceId,
  connection: ClaudeSetupTokenConnection,
  context: ProviderAuthFlowContext,
) {
  const session = yield* connection.begin;
  yield* Effect.addFinalizer(() => Effect.uninterruptible(session.stop.pipe(Effect.ignore)));
  const notices = yield* Queue.unbounded<ClaudeSetupTokenEvent | "closed" | "submitted">();
  yield* session.observations.pipe(
    Stream.runForEach((event) => Queue.offer(notices, event).pipe(Effect.asVoid)),
    Effect.andThen(Queue.offer(notices, "closed").pipe(Effect.asVoid)),
    Effect.forkScoped,
  );
  let page: string | undefined;
  // When the code went in. Claude answers within seconds; silence is reported, not waited out.
  let submittedAt: number | undefined;
  let rejected = false;
  while (true) {
    const notice =
      submittedAt === undefined
        ? yield* Queue.take(notices)
        : yield* Queue.take(notices).pipe(
            Effect.timeoutOrElse({
              duration: Duration.millis(
                Math.max(0, submittedAt + CLAUDE_CODE_ANSWER_MS - (yield* Clock.currentTimeMillis)),
              ),
              orElse: () => Effect.succeed("silent" as const),
            }),
          );
    if (notice === "silent") return yield* failure(instanceId, CLAUDE_CODE_SILENT);
    if (notice === "submitted") {
      submittedAt ??= yield* Clock.currentTimeMillis;
      continue;
    }
    if (notice === "closed")
      return yield* failure(
        instanceId,
        "Claude Code stopped before it created a sign-in for every host. Start again.",
      );
    if (notice.refused)
      return yield* failure(
        instanceId,
        "This host's Claude Code policy does not allow a sign-in shared across hosts. Sign in for this host only.",
      );
    if (notice.token) {
      yield* session.stop;
      yield* context.verifying;
      return notice.token;
    }
    const login = notice.login;
    if (!login) continue;
    if (login.interrupted) return yield* failure(instanceId, "Sign-in cancelled.");
    if (login.expired) return yield* failure(instanceId, "Sign-in expired. Start again.");
    if (login.url !== undefined && login.url !== page) {
      const first = page === undefined;
      page = login.url;
      if (first) yield* publishClaudeSignInPage(context, login.url);
    }
    if (login.wrongCode && submittedAt !== undefined) {
      // "Press Enter to retry": Claude prints a new page and asks for a code again.
      submittedAt = undefined;
      rejected = true;
      yield* session.write("\r");
      continue;
    }
    if (login.codePrompt && page && submittedAt === undefined)
      yield* publishClaudeCodePrompt(
        context,
        page,
        session.write,
        Queue.offer(notices, "submitted").pipe(Effect.asVoid),
        rejected ? CLAUDE_WRONG_CODE : undefined,
      );
  }
});

export function makeClaudeSetupTokenConnection(input: {
  readonly instanceId: ProviderInstanceId;
  readonly binaryPath: string;
  readonly configDir: string;
  readonly cwd: string;
  readonly environment: NodeJS.ProcessEnv;
}): ClaudeSetupTokenConnection {
  const environment = claudeLoginEnvironment(input.environment, input.configDir);
  return {
    begin: Effect.gen(function* () {
      const notices = yield* Queue.unbounded<ClaudeSetupTokenEvent>();
      let observation = initialClaudeSetupTokenObservation;
      const pty = yield* spawnClaudeCliPty({
        instanceId: input.instanceId,
        binaryPath: input.binaryPath,
        args: ["setup-token"],
        cols: SETUP_TOKEN_COLUMNS,
        cwd: input.cwd,
        environment,
        onChunk: (chunk) =>
          Effect.suspend(() => {
            observation = observeClaudeSetupTokenChunk(observation, chunk);
            return observation.event
              ? Queue.offer(notices, observation.event).pipe(Effect.asVoid)
              : Effect.void;
          }),
        onExit: Queue.shutdown(notices).pipe(Effect.asVoid),
      });
      return {
        observations: Stream.fromQueue(notices),
        write: pty.write,
        stop: pty.stop,
      } satisfies ClaudeSetupTokenSession;
    }),
  };
}

const withoutToken = (environment: ProviderInstanceEnvironment | undefined) =>
  (environment ?? []).filter((variable) => variable.name !== CLAUDE_OAUTH_TOKEN_ENV);

/**
 * Save (or, with `undefined`, remove) the instance's long-lived sign-in as a sensitive environment
 * variable. Settings move the value to the secret store, and the change rebuilds the instance so
 * every Claude process it starts uses it. Returns whether anything changed.
 */
export const writeClaudeOAuthToken = Effect.fn("writeClaudeOAuthToken")(function* (
  settings: ServerSettingsService["Service"],
  instanceId: ProviderInstanceId,
  token: Redacted.Redacted<string> | undefined,
) {
  const failed = new ProviderSetupError({
    instanceId,
    operation: token === undefined ? "logout" : "import",
    detail:
      token === undefined
        ? "Could not remove Claude's sign-in on this host. Try again."
        : "Could not save Claude's sign-in on this host. Try again.",
  });
  const current = yield* settings.getSettings.pipe(Effect.mapError(() => failed));
  const existing = current.providerInstances[instanceId];
  const kept = withoutToken(existing?.environment);
  if (token === undefined && kept.length === (existing?.environment?.length ?? 0)) return false;
  yield* settings
    .updateProviderInstance({
      operation: "upsert",
      instanceId,
      instance: {
        ...(existing ?? { driver: CLAUDE_DRIVER }),
        environment:
          token === undefined
            ? kept
            : [
                ...kept,
                { name: CLAUDE_OAUTH_TOKEN_ENV, value: Redacted.value(token), sensitive: true },
              ],
      },
    })
    .pipe(Effect.mapError(() => failed));
  return true;
});

/** The instance's saved long-lived sign-in, for the fleet to share with the other hosts. */
export const readClaudeOAuthToken = Effect.fn("readClaudeOAuthToken")(function* (
  settings: ServerSettingsService["Service"],
  instanceId: ProviderInstanceId,
) {
  const current = yield* settings.getSettings.pipe(
    Effect.mapError(
      () =>
        new ProviderSetupError({
          instanceId,
          operation: "export",
          detail: "Could not read Claude's sign-in on this host.",
        }),
    ),
  );
  const saved = current.providerInstances[instanceId]?.environment?.find(
    (variable) => variable.name === CLAUDE_OAUTH_TOKEN_ENV,
  );
  return typeof saved?.value === "string" && saved.value.length > 0
    ? Redacted.make(saved.value)
    : undefined;
});
