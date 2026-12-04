import type { ServerProviderUsageWindow } from "@t3tools/contracts";
import { INCLUDED_API_ROUTE_ID } from "@t3tools/provider-core/server/includedApiKey";
import { clampPercent } from "@t3tools/provider-core/server/usageLimits";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Schema from "effect/Schema";

/**
 * What the API credit a plan bundles has spent, read with the organization's admin key. Neither
 * OpenAI nor Anthropic reports the credit balance itself, so the line shows the plan's monthly
 * credit minus this month's cost. Credits renew with the billing cycle; the calendar month is the
 * closest period the cost endpoints can be asked for.
 */

const OPENAI_COSTS_URL = "https://api.openai.com/v1/organization/costs";
const ANTHROPIC_COSTS_URL = "https://api.anthropic.com/v1/organizations/cost_report";
const MAX_PAGES = 4;

export interface PlanApiCredit {
  readonly included: boolean;
  /** Absent where the plan pools credit per seat, so the total is unknown here. */
  readonly monthlyUsd?: number;
}

/** Monthly API credit by the ChatGPT plan label (`codexPlanLabel`). Plus and Enterprise have none. */
export function codexPlanApiCredit(label: string | undefined): PlanApiCredit {
  if (!label) return { included: false };
  if (/\bPro 500\b/.test(label)) return { included: true, monthlyUsd: 500 };
  if (/\bPro 100\b/.test(label)) return { included: true, monthlyUsd: 100 };
  if (/\bPro\b/.test(label)) return { included: true, monthlyUsd: 200 };
  if (/\bBusiness\b/.test(label)) return { included: true };
  return { included: false };
}

/** Monthly API credit by the Claude plan label. Pro and Enterprise have none. */
export function claudePlanApiCredit(label: string | undefined): PlanApiCredit {
  if (!label) return { included: false };
  if (/\bUltra\b/.test(label)) return { included: true, monthlyUsd: 200 };
  if (/\bMax\b/.test(label)) return { included: true, monthlyUsd: 100 };
  if (/\bTeam\b/.test(label)) return { included: true };
  return { included: false };
}

export function monthBounds(now: Date): { readonly start: Date; readonly end: Date } {
  // @effect-diagnostics-next-line globalDate:off - UTC calendar-month bounds of a given instant.
  const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  // @effect-diagnostics-next-line globalDate:off - UTC calendar-month bounds of a given instant.
  const end = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1));
  return { start, end };
}

const CostPage = Schema.Struct({
  data: Schema.Array(
    Schema.Struct({
      results: Schema.Array(
        Schema.Struct({
          amount: Schema.Union([
            // OpenAI: { value, currency } in dollars.
            Schema.Struct({ value: Schema.Number }),
            // Anthropic: a decimal string in cents.
            Schema.String,
          ]),
        }),
      ),
    }),
  ),
  has_more: Schema.optional(Schema.NullOr(Schema.Boolean)),
  next_page: Schema.optional(Schema.NullOr(Schema.String)),
});
type CostPage = typeof CostPage.Type;

export class IncludedApiSpendError extends Schema.TaggedError<IncludedApiSpendError>()(
  "IncludedApiSpendError",
  { status: Schema.Number },
) {
  override get message(): string {
    return `The cost report returned HTTP ${this.status}.`;
  }
}

/** Dollars in one page: OpenAI reports dollars, Anthropic cents. */
export function sumCostPage(page: CostPage): number {
  let total = 0;
  for (const bucket of page.data) {
    for (const result of bucket.results) {
      const amount =
        typeof result.amount === "string" ? Number(result.amount) / 100 : result.amount.value;
      if (Number.isFinite(amount)) total += amount;
    }
  }
  return total;
}

const readCosts = Effect.fn("readIncludedApiCosts")(function* (
  request: (page: string | undefined) => HttpClientRequest.HttpClientRequest,
) {
  const client = yield* HttpClient.HttpClient;
  let total = 0;
  let page: string | undefined;
  for (let index = 0; index < MAX_PAGES; index += 1) {
    const response = yield* client.execute(request(page));
    if (response.status < 200 || response.status >= 300) {
      yield* response.text.pipe(Effect.ignore);
      return yield* new IncludedApiSpendError({ status: response.status });
    }
    const body = yield* HttpClientResponse.schemaBodyJson(CostPage)(response);
    total += sumCostPage(body);
    if (!body.has_more || !body.next_page) break;
    page = body.next_page;
  }
  return total;
});

export const readOpenAiMonthSpend = (adminKey: string, now: Date) => {
  const { start } = monthBounds(now);
  return readCosts((page) =>
    HttpClientRequest.get(OPENAI_COSTS_URL).pipe(
      HttpClientRequest.setUrlParams({
        start_time: String(Math.floor(start.getTime() / 1000)),
        bucket_width: "1d",
        limit: "31",
        ...(page ? { page } : {}),
      }),
      HttpClientRequest.bearerToken(adminKey),
    ),
  );
};

export const readAnthropicMonthSpend = (adminKey: string, now: Date) => {
  const { start } = monthBounds(now);
  return readCosts((page) =>
    HttpClientRequest.get(ANTHROPIC_COSTS_URL).pipe(
      HttpClientRequest.setUrlParams({
        starting_at: start.toISOString(),
        bucket_width: "1d",
        limit: "31",
        ...(page ? { page } : {}),
      }),
      HttpClientRequest.setHeader("x-api-key", adminKey),
      HttpClientRequest.setHeader("anthropic-version", "2023-06-01"),
    ),
  );
};

const usd = (value: number) => `$${value.toFixed(2)}`;

/**
 * The API credit line. Spend comes from the admin key; the total from the plan. With neither,
 * there is nothing to meter and the route shows only its setup state.
 */
export function includedApiWindow(input: {
  readonly monthlyUsd: number | undefined;
  readonly spentUsd: number | undefined;
  readonly now: Date;
}): ServerProviderUsageWindow | undefined {
  const { monthlyUsd, spentUsd } = input;
  if (monthlyUsd === undefined && spentUsd === undefined) return undefined;
  const base = {
    id: INCLUDED_API_ROUTE_ID,
    routeId: INCLUDED_API_ROUTE_ID,
    kind: "monthly" as const,
    label: "API credits",
    resetsAt: monthBounds(input.now).end.toISOString(),
    currency: "USD",
    ...(monthlyUsd === undefined ? {} : { allowanceAmount: monthlyUsd }),
  };
  if (spentUsd === undefined) return { ...base, usedPercent: 0, meter: "unreported" };
  if (monthlyUsd === undefined || monthlyUsd <= 0) {
    return {
      ...base,
      usedPercent: 0,
      meter: "amount",
      remainingAmount: `${usd(spentUsd)} spent this month`,
    };
  }
  return {
    ...base,
    usedPercent: clampPercent((spentUsd / monthlyUsd) * 100),
    meter: "amount",
    remainingAmount: Math.max(0, Math.round((monthlyUsd - spentUsd) * 100) / 100),
  };
}
