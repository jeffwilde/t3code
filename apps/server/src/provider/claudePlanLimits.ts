import * as Clock from "effect/Clock";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Ref from "effect/Ref";

/** Shown when this host's Claude login cannot read plan limits. */
export const CLAUDE_PLAN_LIMITS_MESSAGE =
  "Plan limits are read by a host signed in with the full Claude login.";

const NEGATIVE_FOR = Duration.hours(1);

/** The environment a plan-limits probe uses: the process env with the shared token removed. */
export function withoutSharedClaudeToken(processEnv: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  if (!processEnv.CLAUDE_CODE_OAUTH_TOKEN?.trim()) return processEnv;
  const next = { ...processEnv };
  delete next.CLAUDE_CODE_OAUTH_TOKEN;
  return next;
}

/** A subscription whose get_usage answer includes rate limits. That is a full Claude sign-in. */
export function holdsFullClaudeSignIn(probe: {
  readonly subscriptionType?: string | undefined;
  readonly usage?: { readonly rate_limits_available?: boolean | undefined } | undefined;
}): boolean {
  return Boolean(probe.subscriptionType) && probe.usage?.rate_limits_available === true;
}

export interface ClaudePlanProbe {
  readonly subscriptionType?: string | undefined;
  readonly apiKeySource?: string | undefined;
  readonly usage?:
    | {
        readonly rate_limits_available?: boolean | undefined;
        readonly rate_limits?: unknown;
      }
    | undefined;
  readonly usageCheckedAt?: string | undefined;
}

export type ClaudePlanLimitRead<A> =
  | { readonly _tag: "probe-failed" }
  | { readonly _tag: "unsupported" }
  | { readonly _tag: "full"; readonly probe: A; readonly environment: NodeJS.ProcessEnv };

export interface PlanLimitCache {
  readonly allowProbe: Effect.Effect<boolean>;
  readonly rememberNegative: Effect.Effect<void>;
  readonly clear: Effect.Effect<void>;
}

/** A negative full-sign-in probe is kept for an hour, or until `clear` (sign-in or sign-out). */
export const makePlanLimitCache: Effect.Effect<PlanLimitCache> = Effect.gen(function* () {
  const negativeUntil = yield* Ref.make<number | undefined>(undefined);
  const allowProbe = Effect.gen(function* () {
    const until = yield* Ref.get(negativeUntil);
    if (until === undefined) return true;
    return (yield* Clock.currentTimeMillis) >= until;
  });
  const rememberNegative = Effect.gen(function* () {
    const now = yield* Clock.currentTimeMillis;
    yield* Ref.set(negativeUntil, now + Duration.toMillis(NEGATIVE_FOR));
  });
  return {
    allowProbe,
    rememberNegative,
    clear: Ref.set(negativeUntil, undefined),
  };
});

/**
 * Probe plan limits without the shared inference token. A negative answer is not probed again
 * until the cache is cleared or an hour has passed. A probe that throws is not cached: the caller
 * keeps today's probe-failed result.
 */
export const readClaudePlanLimits = Effect.fn("readClaudePlanLimits")(function* <
  A extends ClaudePlanProbe,
  E,
  R,
>(input: {
  readonly processEnv: NodeJS.ProcessEnv;
  readonly cache: PlanLimitCache;
  readonly probe: (environment: NodeJS.ProcessEnv) => Effect.Effect<A, E, R>;
}) {
  const environment = withoutSharedClaudeToken(input.processEnv);
  if (!(yield* input.cache.allowProbe)) return { _tag: "unsupported" as const };
  const probed = yield* input.probe(environment).pipe(Effect.result);
  if (probed._tag === "Failure") return { _tag: "probe-failed" as const };
  if (!holdsFullClaudeSignIn(probed.success)) {
    yield* input.cache.rememberNegative;
    return { _tag: "unsupported" as const };
  }
  yield* input.cache.clear;
  return { _tag: "full" as const, probe: probed.success, environment };
});

/**
 * Reset credits are read only from a full sign-in, and only where Claude Code keeps that
 * sign-in in a file. macOS keeps it in the Keychain, which this server does not read.
 */
export function claudePlanResetsApply(input: {
  readonly full: boolean;
  readonly usesSavedOAuth: boolean;
  readonly unavailable: boolean;
  readonly platform: string;
}): boolean {
  return input.full && input.usesSavedOAuth && !input.unavailable && input.platform !== "darwin";
}

/** `usesSavedOAuth` from the limits probe's environment, which has no shared token. */
export function claudePlanUsesSavedOAuth(
  probe: ClaudePlanProbe,
  environment: NodeJS.ProcessEnv,
): boolean {
  return (
    Boolean(probe.subscriptionType) &&
    !probe.apiKeySource &&
    !environment.CLAUDE_CODE_OAUTH_TOKEN?.trim()
  );
}
