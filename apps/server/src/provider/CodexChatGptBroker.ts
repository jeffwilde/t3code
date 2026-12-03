import {
  EnvironmentId,
  ProviderInstanceId,
  ProviderSetupError,
  TrimmedNonEmptyString,
} from "@t3tools/contracts";
import type * as CodexClient from "effect-codex-app-server/client";
import * as CodexErrors from "effect-codex-app-server/errors";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";

/**
 * Codex's ChatGPT sign-in, brokered across a fleet. One custodian host keeps the only refresh
 * token, inside its own Codex login. Every other host runs its Codex app-servers in external-token
 * mode and asks the custodian for a short-lived access token whenever Codex wants a new one, so one
 * refresh lineage serves the whole fleet. Only access tokens leave the custodian.
 */

export const CODEX_BROKERED_METHOD_ID = "chatgpt-brokered";

/** What a custodian hands a member; the fleet seals it to the member's host key. */
export const CodexBrokeredTokens = Schema.Struct({
  accessToken: TrimmedNonEmptyString,
  chatgptAccountId: TrimmedNonEmptyString,
  chatgptPlanType: Schema.NullOr(Schema.String),
});
export type CodexBrokeredTokens = typeof CodexBrokeredTokens.Type;
export const encodeCodexBrokeredTokens = Schema.encodeSync(
  Schema.fromJsonString(CodexBrokeredTokens),
);
export const decodeCodexBrokeredTokens = Schema.decodeUnknownEffect(
  Schema.fromJsonString(CodexBrokeredTokens),
);

/** Which custodian a member host's Codex instance takes its ChatGPT sign-in from. */
export const CodexBrokerBinding = Schema.Struct({
  custodian: EnvironmentId,
  credentialId: TrimmedNonEmptyString,
});
export type CodexBrokerBinding = typeof CodexBrokerBinding.Type;
export const encodeCodexBrokerBinding = Schema.encodeSync(
  Schema.fromJsonString(CodexBrokerBinding),
);
const decodeCodexBrokerBinding = Schema.decodeUnknownOption(
  Schema.fromJsonString(CodexBrokerBinding),
);

export type CodexBrokerReason = "initial" | "unauthorized";

const AccessTokenClaims = Schema.Struct({
  exp: Schema.optionalKey(Schema.Number),
  "https://api.openai.com/auth": Schema.optionalKey(
    Schema.Struct({
      chatgpt_account_id: Schema.optionalKey(Schema.String),
      chatgpt_plan_type: Schema.optionalKey(Schema.String),
    }),
  ),
});
const decodeAccessTokenClaims = Schema.decodeUnknownOption(
  Schema.fromJsonString(AccessTokenClaims),
);

/** Reads, never verifies, the claims of a ChatGPT access token this host already holds. */
export function codexAccessTokenClaims(token: string):
  | {
      readonly expiresAtMs?: number;
      readonly chatgptAccountId?: string;
      readonly chatgptPlanType?: string;
    }
  | undefined {
  const payload = token.split(".")[1];
  if (payload === undefined) return undefined;
  let json: string;
  try {
    json = Buffer.from(payload, "base64url").toString("utf8");
  } catch {
    return undefined;
  }
  return Option.match(decodeAccessTokenClaims(json), {
    onNone: () => undefined,
    onSome: (claims) => {
      const auth = claims["https://api.openai.com/auth"];
      return {
        ...(claims.exp === undefined ? {} : { expiresAtMs: claims.exp * 1000 }),
        ...(auth?.chatgpt_account_id ? { chatgptAccountId: auth.chatgpt_account_id } : {}),
        ...(auth?.chatgpt_plan_type ? { chatgptPlanType: auth.chatgpt_plan_type } : {}),
      };
    },
  });
}

type AppServerClient = CodexClient.CodexAppServerClient["Service"];

// Codex itself refreshes within five minutes of expiry; hand out a token with more left than that.
const ISSUE_MARGIN_MS = 10 * 60_000;

const noSignIn = (instanceId: ProviderInstanceId) =>
  new ProviderSetupError({
    instanceId,
    operation: "broker",
    detail: "This host has no ChatGPT sign-in for Codex to share.",
  });

/**
 * Custodian side: read the access token of this host's own Codex ChatGPT login through the
 * app-server. Codex refreshes it itself when asked, so T3 never holds the refresh token.
 */
export const issueCodexBrokeredTokens = Effect.fn("issueCodexBrokeredTokens")(function* (
  instanceId: ProviderInstanceId,
  client: AppServerClient,
  reason: CodexBrokerReason,
) {
  const read = (refreshToken: boolean) =>
    client
      .request("getAuthStatus", { includeToken: true, refreshToken })
      .pipe(Effect.mapError(() => noSignIn(instanceId)));
  let status = yield* read(reason === "unauthorized");
  const now = yield* Clock.currentTimeMillis;
  let claims = status.authToken ? codexAccessTokenClaims(status.authToken) : undefined;
  if (
    reason !== "unauthorized" &&
    claims?.expiresAtMs !== undefined &&
    claims.expiresAtMs - now < ISSUE_MARGIN_MS
  ) {
    status = yield* read(true);
    claims = status.authToken ? codexAccessTokenClaims(status.authToken) : undefined;
  }
  // An API key or any other login is not a ChatGPT sign-in to broker.
  if (status.authMethod !== "chatgpt" || !status.authToken || !claims?.chatgptAccountId)
    return yield* noSignIn(instanceId);
  return {
    accessToken: status.authToken,
    chatgptAccountId: claims.chatgptAccountId,
    chatgptPlanType: claims.chatgptPlanType ?? null,
  } satisfies CodexBrokeredTokens;
});

/**
 * Member side: sign one app-server process in with tokens from the custodian, and answer its
 * refresh requests the same way. Codex keeps external tokens in memory only. If the custodian
 * cannot answer, the process keeps this host's own login, so the per-host sign-in still works.
 */
export const loginWithBrokeredTokens = Effect.fn("loginWithBrokeredTokens")(function* (
  client: AppServerClient,
  fetch: (reason: CodexBrokerReason) => Effect.Effect<CodexBrokeredTokens, ProviderSetupError>,
) {
  yield* client.handleServerRequest("account/chatgptAuthTokens/refresh", () =>
    fetch("unauthorized").pipe(
      Effect.mapError(() =>
        CodexErrors.CodexAppServerRequestError.internalError(
          "The fleet's ChatGPT custodian did not issue a new token.",
        ),
      ),
    ),
  );
  const tokens = yield* fetch("initial").pipe(Effect.option);
  if (Option.isNone(tokens)) {
    yield* Effect.logWarning("codex.broker.unavailable: using this host's own Codex login.");
    return false;
  }
  return yield* client
    .request("account/login/start", { type: "chatgptAuthTokens", ...tokens.value })
    .pipe(
      Effect.map((response) => response.type === "chatgptAuthTokens"),
      Effect.catch((cause) =>
        Effect.logWarning("codex.broker.login-failed: using this host's own Codex login.", {
          cause,
        }).pipe(Effect.as(false)),
      ),
    );
});

/**
 * The fleet's transport to a custodian (W1's `POST /api/fleet/credential/broker`). Absent until
 * the fleet core provides it; a host without it keeps its own Codex login.
 */
export class CodexChatGptBrokerClient extends Context.Service<
  CodexChatGptBrokerClient,
  {
    readonly fetch: (
      request: CodexBrokerBinding & {
        readonly instanceId: ProviderInstanceId;
        readonly reason: CodexBrokerReason;
      },
    ) => Effect.Effect<CodexBrokeredTokens, ProviderSetupError>;
  }
>()("t3/provider/CodexChatGptBroker/CodexChatGptBrokerClient") {}

export interface CodexCustodianIssue {
  readonly instanceId: ProviderInstanceId;
  readonly requester: EnvironmentId;
  readonly reason: CodexBrokerReason;
}

/**
 * The custodian's side, which the fleet's broker route calls after it has checked the requesting
 * member's host key. Each native Codex instance with its own ChatGPT login registers here.
 */
export class CodexChatGptCustodian extends Context.Service<
  CodexChatGptCustodian,
  {
    readonly register: (
      instanceId: ProviderInstanceId,
      issue: (reason: CodexBrokerReason) => Effect.Effect<CodexBrokeredTokens, ProviderSetupError>,
    ) => Effect.Effect<void, never, Scope.Scope>;
    readonly issue: (
      input: CodexCustodianIssue,
    ) => Effect.Effect<CodexBrokeredTokens, ProviderSetupError>;
    /** Tokens issued per member and instance, for the host record. */
    readonly issued: Effect.Effect<ReadonlyMap<string, number>>;
    /** A removed host gets nothing more. */
    readonly revoke: (requester: EnvironmentId) => Effect.Effect<void>;
  }
>()("t3/provider/CodexChatGptBroker/CodexChatGptCustodian") {}

export const issuedKey = (requester: EnvironmentId, instanceId: ProviderInstanceId) =>
  `${requester}\0${instanceId}`;

export const layerCustodian = Layer.effect(
  CodexChatGptCustodian,
  Effect.gen(function* () {
    const issuers = yield* Ref.make(
      new Map<
        ProviderInstanceId,
        (reason: CodexBrokerReason) => Effect.Effect<CodexBrokeredTokens, ProviderSetupError>
      >(),
    );
    const counts = yield* Ref.make(new Map<string, number>());
    const revoked = yield* Ref.make(new Set<EnvironmentId>());
    // Concurrent refresh requests would rotate the custodian's refresh token once each.
    const serial = yield* Semaphore.make(1);
    return CodexChatGptCustodian.of({
      register: Effect.fn("CodexChatGptCustodian.register")(function* (instanceId, issue) {
        yield* Effect.acquireRelease(
          Ref.update(issuers, (current) => new Map(current).set(instanceId, issue)),
          () =>
            Ref.update(issuers, (current) => {
              const next = new Map(current);
              if (next.get(instanceId) === issue) next.delete(instanceId);
              return next;
            }),
        );
      }),
      issue: Effect.fn("CodexChatGptCustodian.issue")(function* (input) {
        if ((yield* Ref.get(revoked)).has(input.requester))
          return yield* noSignIn(input.instanceId);
        const issue = (yield* Ref.get(issuers)).get(input.instanceId);
        if (issue === undefined) return yield* noSignIn(input.instanceId);
        const tokens = yield* serial.withPermit(issue(input.reason));
        yield* Ref.update(counts, (current) => {
          const key = issuedKey(input.requester, input.instanceId);
          return new Map(current).set(key, (current.get(key) ?? 0) + 1);
        });
        return tokens;
      }),
      issued: Ref.get(counts),
      revoke: Effect.fn("CodexChatGptCustodian.revoke")(function* (requester) {
        yield* Ref.update(revoked, (current) => new Set(current).add(requester));
      }),
    });
  }),
);

/** Stand-in for the fleet API until W1's transport exists: ask a custodian in this process. */
export const layerBrokerClientInProcess = (requester: EnvironmentId) =>
  Layer.effect(
    CodexChatGptBrokerClient,
    Effect.gen(function* () {
      const custodian = yield* CodexChatGptCustodian;
      return CodexChatGptBrokerClient.of({
        fetch: Effect.fn("CodexChatGptBrokerClient.fetch")(function* (request) {
          return yield* custodian.issue({
            instanceId: request.instanceId,
            requester,
            reason: request.reason,
          });
        }),
      });
    }),
  );

/** A member's binding lives in this host's secret store, beside the instance's other sign-ins. */
export const makeCodexBrokerBindingStore = <E>(store: {
  readonly get: Effect.Effect<Option.Option<Uint8Array>, E>;
  readonly set: (bytes: Uint8Array) => Effect.Effect<void, E>;
  readonly remove: Effect.Effect<void, E>;
}) => ({
  read: store.get.pipe(
    Effect.map((bytes) =>
      Option.flatMap(bytes, (value) => decodeCodexBrokerBinding(new TextDecoder().decode(value))),
    ),
    Effect.orElseSucceed(() => Option.none<CodexBrokerBinding>()),
  ),
  write: (instanceId: ProviderInstanceId, binding: CodexBrokerBinding | undefined) =>
    (binding === undefined
      ? store.remove
      : store.set(new TextEncoder().encode(encodeCodexBrokerBinding(binding)))
    ).pipe(
      Effect.mapError(
        () =>
          new ProviderSetupError({
            instanceId,
            operation: "import",
            detail: "Could not save the fleet's ChatGPT sign-in on this host. Try again.",
          }),
      ),
    ),
});
export interface CodexBrokerBindingStore {
  readonly read: Effect.Effect<Option.Option<CodexBrokerBinding>>;
  readonly write: (
    instanceId: ProviderInstanceId,
    binding: CodexBrokerBinding | undefined,
  ) => Effect.Effect<void, ProviderSetupError>;
}
