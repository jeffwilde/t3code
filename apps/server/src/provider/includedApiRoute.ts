import type {
  ProviderInstanceId,
  ResolvedProviderInstanceEnvironment,
  ServerProvider,
} from "@t3tools/contracts";
import {
  ANTHROPIC_INCLUDED_API,
  includedApiRouteState,
  makeIncludedApiKeyStore,
  OPENAI_INCLUDED_API,
  withIncludedApiKey,
  withIncludedApiRoute,
} from "@t3tools/provider-core/server/includedApiKey";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as Ref from "effect/Ref";

import {
  claudePlanApiCredit,
  codexPlanApiCredit,
  includedApiWindow,
  readAnthropicMonthSpend,
  readOpenAiMonthSpend,
  type PlanApiCredit,
} from "./includedApiSpend.ts";

const SPEND_TTL_MS = 10 * 60 * 1000;

type UsageLimitsProbeResult =
  | ServerProvider["usageLimits"]
  | {
      readonly usageLimits: ServerProvider["usageLimits"];
      readonly auth?: {
        readonly email?: string | undefined;
        readonly workspaceId?: string | undefined;
        readonly label?: string | undefined;
      };
    };

/**
 * One Codex or Claude instance's API credit route: its keys, its line in the subscription's
 * limits, and the environment a session on it resolves against.
 */
export const makeIncludedApiRoute = Effect.fn("makeIncludedApiRoute")(function* (input: {
  readonly driver: "codex" | "claudeAgent";
  readonly instanceId: ProviderInstanceId;
  readonly environment: ResolvedProviderInstanceEnvironment;
}) {
  const codex = input.driver === "codex";
  const provider = codex ? OPENAI_INCLUDED_API : ANTHROPIC_INCLUDED_API;
  const planCredit = codex ? codexPlanApiCredit : claudePlanApiCredit;
  const readSpend = codex ? readOpenAiMonthSpend : readAnthropicMonthSpend;
  const store = yield* makeIncludedApiKeyStore({ ...input, provider });
  const httpClient = yield* HttpClient.HttpClient;
  const plan = yield* Ref.make<PlanApiCredit>({ included: false });
  const spend = yield* Ref.make<
    { readonly adminKey: string; readonly at: number; readonly usd: number | undefined } | undefined
  >(undefined);

  const spentUsd = Effect.fn("IncludedApiRoute.spentUsd")(function* (adminKey: string) {
    const now = yield* Clock.currentTimeMillis;
    const cached = yield* Ref.get(spend);
    if (cached && cached.adminKey === adminKey && now - cached.at < SPEND_TTL_MS) return cached.usd;
    // @effect-diagnostics-next-line globalDateInEffect:off - The cost report takes a calendar instant from the Effect clock.
    const usd = yield* readSpend(adminKey, new Date(now)).pipe(
      Effect.provideService(HttpClient.HttpClient, httpClient),
      // A refused or unreachable report leaves the line without a figure, never fails the probe.
      Effect.orElseSucceed(() => undefined),
    );
    yield* Ref.set(spend, { adminKey, at: now, usd });
    return usd;
  });

  const decorateLimits = Effect.fn("IncludedApiRoute.decorateLimits")(function* (
    limits: ServerProvider["usageLimits"],
  ) {
    if (limits === undefined) return limits;
    const keys = yield* store.read;
    const credit = yield* Ref.get(plan);
    // Codex: what the plan includes is its own route (`credits.balance`, "API usage included
    // with plan"), so an API key route appears only once a host has a key.
    const state = includedApiRouteState({
      planIncludesApi: input.driver === "codex" ? false : credit.included,
      keys,
    });
    const window =
      state === undefined
        ? undefined
        : includedApiWindow({
            monthlyUsd: credit.monthlyUsd,
            spentUsd: keys?.adminKey ? yield* spentUsd(keys.adminKey) : undefined,
            // @effect-diagnostics-next-line globalDateInEffect:off - The window is a calendar month read from the Effect clock.
            now: new Date(yield* Clock.currentTimeMillis),
          });
    return withIncludedApiRoute(limits, { state, window });
  });

  const rememberPlan = (label: string | undefined) =>
    label === undefined ? Effect.void : Ref.set(plan, planCredit(label));

  return {
    store,
    provider,
    /** A full check's provider, with the route and its line. */
    decorate: Effect.fn("IncludedApiRoute.decorate")(function* (snapshot: ServerProvider) {
      yield* rememberPlan(snapshot.auth.label);
      return {
        ...snapshot,
        burnRoutes: true,
        usageLimits: yield* decorateLimits(snapshot.usageLimits),
      } satisfies ServerProvider;
    }),
    /** A usage-only refresh, with the plan the last full check reported. */
    decorateUsage: Effect.fn("IncludedApiRoute.decorateUsage")(function* (
      result: UsageLimitsProbeResult,
    ) {
      if (result !== undefined && "usageLimits" in result) {
        yield* rememberPlan(result.auth?.label);
        return { ...result, usageLimits: yield* decorateLimits(result.usageLimits) };
      }
      return yield* decorateLimits(result);
    }),
    /** What the route resolver reads: the stored key under its route name. */
    routeEnvironment: store.read.pipe(
      Effect.map((keys) => withIncludedApiKey(input.environment, provider, keys)),
    ),
  };
});

export type IncludedApiRoute = Effect.Success<ReturnType<typeof makeIncludedApiRoute>>;
