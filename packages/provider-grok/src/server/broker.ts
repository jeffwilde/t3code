import {
  EnvironmentId,
  ProviderSetupError,
  TrimmedNonEmptyString,
  type ProviderInstanceId,
} from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";

/**
 * Grok Build's xAI sign-in, brokered across a fleet. The host that signed in (the custodian) keeps
 * the only refresh token, inside its own `grok` login. Every other host borrows short-lived access
 * tokens from it: its `grok` runs with `GROK_AUTH_PROVIDER_COMMAND`, a script that prints the
 * token this host last received, so Grok asks for a new one exactly the way an enterprise auth
 * provider is asked. Only access tokens leave the custodian, so one refresh lineage serves the
 * whole fleet and no host can rotate another host's refresh token away.
 */

export const GROK_DEVICE_METHOD_ID = "xai-device-code";
export const GROK_BROKERED_METHOD_ID = "xai-brokered";

/** The `auth.json` entry `grok login` writes for an xAI account. */
export const GROK_XAI_AUTH_ENTRY = "https://auth.x.ai::b1a00492-073a-47ea-816f-4c329264a828";
const GROK_LEGACY_AUTH_ENTRY = "https://accounts.x.ai/sign-in";

/** What a custodian hands a member; the fleet seals it to the member's host key. */
export const GrokBrokeredToken = Schema.Struct({
  accessToken: TrimmedNonEmptyString,
  /** Epoch milliseconds. */
  expiresAtMs: Schema.Finite,
});
export type GrokBrokeredToken = typeof GrokBrokeredToken.Type;
export const encodeGrokBrokeredToken = Schema.encodeSync(Schema.fromJsonString(GrokBrokeredToken));
export const decodeGrokBrokeredToken = Schema.decodeUnknownEffect(
  Schema.fromJsonString(GrokBrokeredToken),
);

/** Which custodian a member host's Grok instance borrows its xAI sign-in from. */
export const GrokBrokerBinding = Schema.Struct({
  custodian: EnvironmentId,
  credentialId: TrimmedNonEmptyString,
});
export type GrokBrokerBinding = typeof GrokBrokerBinding.Type;
export const encodeGrokBrokerBinding = Schema.encodeSync(Schema.fromJsonString(GrokBrokerBinding));
export const decodeGrokBrokerBinding = Schema.decodeUnknownOption(
  Schema.fromJsonString(GrokBrokerBinding),
);

export type GrokBrokerReason = "initial" | "unauthorized";

const AuthEntry = Schema.Struct({
  key: Schema.optional(Schema.String),
  auth_mode: Schema.optional(Schema.String),
  refresh_token: Schema.optional(Schema.String),
  expires_at: Schema.optional(Schema.String),
  email: Schema.optional(Schema.String),
});
const decodeAuthFile = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Record(Schema.String, AuthEntry)),
);

export interface GrokAuthEntry {
  readonly key: string;
  readonly expiresAtMs: number;
  /** `oidc` for this host's own sign-in; `external` for a token borrowed through the broker. */
  readonly mode: string;
  readonly ownSignIn: boolean;
  readonly email?: string;
}

/** Reads the xAI entry of a Grok `auth.json`. Never returns the refresh token. */
export function parseGrokAuthFile(contents: string): GrokAuthEntry | undefined {
  return Option.match(decodeAuthFile(contents), {
    onNone: () => undefined,
    onSome: (file) => {
      const entry = file[GROK_XAI_AUTH_ENTRY] ?? file[GROK_LEGACY_AUTH_ENTRY];
      const key = entry?.key?.trim();
      const expiresAtMs = entry?.expires_at ? Date.parse(entry.expires_at) : Number.NaN;
      if (!entry || !key || !Number.isFinite(expiresAtMs)) return undefined;
      const mode = entry.auth_mode ?? "";
      return {
        key,
        expiresAtMs,
        mode,
        // Only a login with its own refresh token is this host's to lend.
        ownSignIn: mode === "oidc" && Boolean(entry.refresh_token?.trim()),
        ...(entry.email?.trim() ? { email: entry.email.trim() } : {}),
      };
    },
  });
}

export function grokHome(
  environment: NodeJS.ProcessEnv,
  homeDirectory: string,
  path: Path.Path,
): string {
  return environment.GROK_HOME?.trim() || path.join(homeDirectory, ".grok");
}

export const readGrokAuthEntry = Effect.fn("readGrokAuthEntry")(function* (home: string) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const contents = yield* fileSystem
    .readFileString(path.join(home, "auth.json"))
    .pipe(Effect.orElseSucceed(() => ""));
  return parseGrokAuthFile(contents);
});

const noSignIn = (instanceId: ProviderInstanceId) =>
  new ProviderSetupError({
    instanceId,
    operation: "broker",
    detail: "This host has no xAI sign-in for Grok Build to share.",
  });

// Grok refreshes five minutes before expiry; hand out a token with well over that left.
export const GROK_ISSUE_MARGIN_MS = 45 * 60_000;

/**
 * Custodian side: hand out this host's own Grok access token. When it is close to expiry, or a
 * member was just refused with it, `refresh` makes this host's `grok` renew it with its own
 * refresh token, so T3 never reads or uses the refresh token itself.
 */
export const issueGrokBrokeredToken = Effect.fn("issueGrokBrokeredToken")(function* (input: {
  readonly instanceId: ProviderInstanceId;
  readonly home: string;
  readonly reason: GrokBrokerReason;
  readonly refresh: Effect.Effect<void, ProviderSetupError>;
}) {
  const now = yield* Clock.currentTimeMillis;
  let entry = yield* readGrokAuthEntry(input.home);
  if (!entry?.ownSignIn) return yield* noSignIn(input.instanceId);
  if (input.reason === "unauthorized" || entry.expiresAtMs - now < GROK_ISSUE_MARGIN_MS) {
    yield* input.refresh;
    entry = yield* readGrokAuthEntry(input.home);
    if (!entry?.ownSignIn) return yield* noSignIn(input.instanceId);
  }
  if (entry.expiresAtMs - (yield* Clock.currentTimeMillis) < 5 * 60_000) {
    return yield* new ProviderSetupError({
      instanceId: input.instanceId,
      operation: "broker",
      detail: "Grok Build could not renew its xAI sign-in on this host. Sign in again here.",
    });
  }
  return { accessToken: entry.key, expiresAtMs: entry.expiresAtMs } satisfies GrokBrokeredToken;
});

/**
 * The fleet's transport to a custodian. Absent until the fleet core provides it; without it a host
 * keeps its own Grok login.
 */
export class GrokBrokerClient extends Context.Service<
  GrokBrokerClient,
  {
    readonly fetch: (
      request: GrokBrokerBinding & {
        readonly instanceId: ProviderInstanceId;
        readonly reason: GrokBrokerReason;
      },
    ) => Effect.Effect<GrokBrokeredToken, ProviderSetupError>;
  }
>()("@t3tools/provider-grok/server/broker/GrokBrokerClient") {}

/**
 * The custodian's side, which the fleet's broker route calls after it has checked the requesting
 * member's host key. Each Grok instance with its own xAI sign-in registers here.
 */
export class GrokCustodian extends Context.Service<
  GrokCustodian,
  {
    readonly register: (
      instanceId: ProviderInstanceId,
      issue: (reason: GrokBrokerReason) => Effect.Effect<GrokBrokeredToken, ProviderSetupError>,
    ) => Effect.Effect<void, never, Scope.Scope>;
    readonly issue: (input: {
      readonly instanceId: ProviderInstanceId;
      readonly requester: EnvironmentId;
      readonly reason: GrokBrokerReason;
    }) => Effect.Effect<GrokBrokeredToken, ProviderSetupError>;
    /** A removed host gets nothing more. */
    readonly revoke: (requester: EnvironmentId) => Effect.Effect<void>;
  }
>()("@t3tools/provider-grok/server/broker/GrokCustodian") {}

export const layerCustodian = Layer.effect(
  GrokCustodian,
  Effect.gen(function* () {
    const issuers = yield* Ref.make(
      new Map<
        ProviderInstanceId,
        (reason: GrokBrokerReason) => Effect.Effect<GrokBrokeredToken, ProviderSetupError>
      >(),
    );
    const revoked = yield* Ref.make(new Set<EnvironmentId>());
    // One refresh at a time: concurrent refreshes would each rotate the refresh token.
    const serial = yield* Semaphore.make(1);
    return GrokCustodian.of({
      register: Effect.fn("GrokCustodian.register")(function* (instanceId, issue) {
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
      issue: Effect.fn("GrokCustodian.issue")(function* (input) {
        if ((yield* Ref.get(revoked)).has(input.requester))
          return yield* noSignIn(input.instanceId);
        const issue = (yield* Ref.get(issuers)).get(input.instanceId);
        if (issue === undefined) return yield* noSignIn(input.instanceId);
        return yield* serial.withPermit(issue(input.reason));
      }),
      revoke: Effect.fn("GrokCustodian.revoke")(function* (requester) {
        yield* Ref.update(revoked, (current) => new Set(current).add(requester));
      }),
    });
  }),
);

/** A member's binding lives in this host's credential store, beside the instance's settings. */
export interface GrokBrokerBindingStore {
  readonly read: Effect.Effect<Option.Option<GrokBrokerBinding>>;
  readonly write: (
    binding: GrokBrokerBinding | undefined,
  ) => Effect.Effect<void, ProviderSetupError>;
}

export const makeGrokBrokerBindingStore = <E>(
  instanceId: ProviderInstanceId,
  store: {
    readonly get: Effect.Effect<Option.Option<Uint8Array>, E>;
    readonly set: (bytes: Uint8Array) => Effect.Effect<void, E>;
    readonly remove: Effect.Effect<void, E>;
  },
): GrokBrokerBindingStore => ({
  read: store.get.pipe(
    Effect.map((bytes) =>
      Option.flatMap(bytes, (value) => decodeGrokBrokerBinding(new TextDecoder().decode(value))),
    ),
    Effect.orElseSucceed(() => Option.none<GrokBrokerBinding>()),
  ),
  write: (binding) =>
    (binding === undefined
      ? store.remove
      : store.set(new TextEncoder().encode(encodeGrokBrokerBinding(binding)))
    ).pipe(
      Effect.mapError(
        () =>
          new ProviderSetupError({
            instanceId,
            operation: "import",
            detail: "Could not save the fleet's Grok Build sign-in on this host. Try again.",
          }),
      ),
    ),
});

/**
 * The script Grok runs as its auth provider on a member host. It prints the token this host last
 * received and how long it has left, so Grok asks again five minutes before it ends. It exits
 * non-zero once the token has expired, which Grok reports as a sign-in to redo.
 */
export const GROK_TOKEN_PROVIDER_SCRIPT = `#!/bin/sh
# Written by RoboCode: Grok Build's shared xAI sign-in on this host.
dir=$(dirname "$0")
exp=$(sed -n 1p "$dir/token" 2>/dev/null)
tok=$(sed -n 2p "$dir/token" 2>/dev/null)
[ -n "$exp" ] && [ -n "$tok" ] || exit 1
left=$((exp - $(date +%s)))
[ "$left" -gt 0 ] || exit 1
printf '{"access_token":"%s","expires_in":%s}\\n' "$tok" "$left"
`;

/** A member renews its borrowed token once less than this is left. */
export const GROK_MEMBER_RENEW_MARGIN_MS = 60 * 60_000;

/** Where a member host keeps its borrowed token and the script that hands it to Grok. */
export interface GrokBorrowedTokenFiles {
  readonly directory: string;
  readonly tokenPath: string;
  readonly scriptPath: string;
}

export const grokBorrowedTokenFiles = (
  stateDir: string,
  instanceId: ProviderInstanceId,
  path: Path.Path,
): GrokBorrowedTokenFiles => {
  const directory = path.join(stateDir, "grok-broker", encodeURIComponent(instanceId));
  return {
    directory,
    tokenPath: path.join(directory, "token"),
    scriptPath: path.join(directory, "token-provider.sh"),
  };
};

export const readBorrowedTokenExpiry = Effect.fn("readBorrowedTokenExpiry")(function* (
  files: GrokBorrowedTokenFiles,
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const contents = yield* fileSystem
    .readFileString(files.tokenPath)
    .pipe(Effect.orElseSucceed(() => ""));
  const [expiry, token] = contents.split("\n");
  const seconds = Number(expiry);
  return token?.trim() && Number.isFinite(seconds) ? seconds * 1000 : undefined;
});

/** Writes the token file (owner-only) and the provider script beside it. */
export const writeBorrowedToken = Effect.fn("writeBorrowedToken")(function* (
  files: GrokBorrowedTokenFiles,
  token: GrokBrokeredToken,
) {
  const fileSystem = yield* FileSystem.FileSystem;
  yield* fileSystem.makeDirectory(files.directory, { recursive: true, mode: 0o700 });
  yield* fileSystem.chmod(files.directory, 0o700);
  const staging = `${files.tokenPath}.${process.pid}.tmp`;
  yield* fileSystem.writeFileString(
    staging,
    `${Math.floor(token.expiresAtMs / 1000)}\n${token.accessToken}\n`,
    { mode: 0o600 },
  );
  yield* fileSystem.chmod(staging, 0o600);
  yield* fileSystem.rename(staging, files.tokenPath);
  yield* fileSystem.writeFileString(files.scriptPath, GROK_TOKEN_PROVIDER_SCRIPT, { mode: 0o700 });
  yield* fileSystem.chmod(files.scriptPath, 0o700);
});

export const removeBorrowedToken = Effect.fn("removeBorrowedToken")(function* (
  files: GrokBorrowedTokenFiles,
) {
  const fileSystem = yield* FileSystem.FileSystem;
  yield* fileSystem.remove(files.directory, { recursive: true }).pipe(Effect.ignore);
});
