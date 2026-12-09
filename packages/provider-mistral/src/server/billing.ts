import type { ServerProviderModel, ServerProviderUsageWindow } from "@t3tools/contracts";
import { clampPercent } from "@t3tools/provider-core/server/usageLimits";
import { createModelCapabilities } from "@t3tools/shared/model";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

export const MISTRAL_API_BASE_URL = "https://api.mistral.ai/v1";
export const MISTRAL_BUDGET_URL = `${MISTRAL_API_BASE_URL}/billing/budget`;
export const MISTRAL_SUBSCRIPTION_URL = `${MISTRAL_API_BASE_URL}/billing/subscription`;
export const MISTRAL_MODELS_URL = `${MISTRAL_API_BASE_URL}/models`;
export const MISTRAL_API_KEY_ENV = "MISTRAL_API_KEY";

const EMPTY_CAPABILITIES = createModelCapabilities({ optionDescriptors: [] });

const BudgetDetail = Schema.Struct({
  currency: Schema.optional(Schema.NullOr(Schema.String)),
  initial_budget: Schema.optional(Schema.NullOr(Schema.Number)),
  payg_enabled: Schema.optional(Schema.Boolean),
  reset_at: Schema.optional(Schema.NullOr(Schema.String)),
  usage_percentage: Schema.optional(Schema.NullOr(Schema.Number)),
  remaining: Schema.optional(Schema.NullOr(Schema.Number)),
  remaining_budget: Schema.optional(Schema.NullOr(Schema.Number)),
});
type BudgetDetail = typeof BudgetDetail.Type;

const decodeRecord = Schema.decodeUnknownOption(Schema.Record(Schema.String, Schema.Unknown));
const decodeBudget = Schema.decodeUnknownOption(BudgetDetail);
const decodeSubscription = Schema.decodeUnknownOption(
  Schema.Struct({
    plan_name: Schema.optional(Schema.NullOr(Schema.String)),
    enterprise: Schema.optional(Schema.Boolean),
    payg_enabled: Schema.optional(Schema.Boolean),
    vibe_payg_enabled: Schema.optional(Schema.Boolean),
  }),
);
const decodeCatalog = Schema.decodeUnknownOption(
  Schema.Struct({
    data: Schema.optional(Schema.Array(Schema.Unknown)),
  }),
);
const decodeModel = Schema.decodeUnknownOption(
  Schema.Struct({
    id: Schema.String,
    name: Schema.optional(Schema.NullOr(Schema.String)),
    deprecation: Schema.optional(Schema.NullOr(Schema.Unknown)),
    capabilities: Schema.optional(
      Schema.Struct({
        completion_chat: Schema.optional(Schema.Boolean),
      }),
    ),
  }),
);

const KNOWN_BUDGETS = {
  vibe_budget: { id: "vibe", label: "Included Vibe usage", spendPool: "vibe" },
  api_budget: { id: "api", label: "Included API usage", spendPool: "api" },
} as const;

/** Minutes in the calendar month that ends at `reset_at`, so the pace marker has a period. */
function windowDurationMins(resetsAt: string): number | undefined {
  const end = Date.parse(resetsAt);
  if (!Number.isFinite(end)) return undefined;
  const date = new Date(end);
  const start = Date.UTC(
    date.getUTCFullYear(),
    date.getUTCMonth() - 1,
    date.getUTCDate(),
    date.getUTCHours(),
    date.getUTCMinutes(),
    date.getUTCSeconds(),
    date.getUTCMilliseconds(),
  );
  const minutes = (end - start) / 60_000;
  return Number.isFinite(minutes) && minutes > 0 ? Math.round(minutes) : undefined;
}

function finite(value: number | null | undefined): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function resetInstant(value: string | null | undefined): string | undefined {
  if (!value) return undefined;
  return Option.match(DateTime.make(value), {
    onNone: () => undefined,
    onSome: DateTime.formatIso,
  });
}

function labelFromKey(key: string): string {
  const label = key.replaceAll("_", " ").replaceAll("-", " ").trim();
  return label.length > 0 ? label : key;
}

function windowFromBudget(
  id: string,
  label: string,
  detail: BudgetDetail,
  options?: {
    readonly modelIds?: ReadonlyArray<string> | undefined;
    readonly spendPool?: "vibe" | "api" | undefined;
  },
): ServerProviderUsageWindow | undefined {
  const usage = finite(detail.usage_percentage);
  const initial = finite(detail.initial_budget);
  const reported = finite(detail.remaining) ?? finite(detail.remaining_budget);
  // The published budget has no remaining field. Derive it only from the two reported numbers.
  const derived =
    reported === undefined && initial !== undefined && usage !== undefined
      ? initial * (1 - usage / 100)
      : undefined;
  const remaining = reported ?? derived;
  let used = usage;
  if (used === undefined && initial !== undefined && initial > 0 && remaining !== undefined) {
    used = (1 - remaining / initial) * 100;
  }
  if (used === undefined) return undefined;
  const currency = typeof detail.currency === "string" ? detail.currency.trim() : "";
  const resetsAt = resetInstant(detail.reset_at);
  const duration = resetsAt === undefined ? undefined : windowDurationMins(resetsAt);
  const modelIds = options?.modelIds?.filter((modelId) => modelId.trim().length > 0);
  return {
    id,
    kind: "monthly",
    label,
    usedPercent: clampPercent(used),
    ...(modelIds && modelIds.length > 0 ? { modelIds: [...modelIds] } : {}),
    ...(resetsAt ? { resetsAt } : {}),
    ...(duration !== undefined ? { windowDurationMins: duration } : {}),
    ...(initial !== undefined ? { allowanceAmount: initial } : {}),
    ...(remaining !== undefined ? { remainingAmount: remaining } : {}),
    ...(currency.length > 0 ? { currency } : {}),
    ...(options?.spendPool ? { spendPool: options.spendPool, routeId: options.spendPool } : {}),
    ...(options?.spendPool === "api" ? { providerIds: ["mistral"] } : {}),
  };
}

export interface MistralBudgetWindowsInput {
  /** OpenCode slugs (`mistral/<id>`) that spend the API allowance. */
  readonly apiModelIds?: ReadonlyArray<string> | undefined;
}

/**
 * Rows from `GET /v1/billing/budget`. Top-level numbers are not meters: a live
 * body repeats the API budget there beside `vibe_budget` and `api_budget`.
 * `payg_enabled` is a flag, not a balance.
 */
export function mistralBudgetsToWindows(
  body: unknown,
  input: MistralBudgetWindowsInput = {},
): ReadonlyArray<ServerProviderUsageWindow> {
  const record = Option.getOrUndefined(decodeRecord(body));
  if (record === undefined) return [];
  const windows: ServerProviderUsageWindow[] = [];
  for (const [key, value] of Object.entries(record)) {
    const detail = Option.getOrUndefined(decodeBudget(value));
    if (detail === undefined) continue;
    if (
      finite(detail.usage_percentage) === undefined &&
      finite(detail.initial_budget) === undefined
    ) {
      continue;
    }
    const known = Object.hasOwn(KNOWN_BUDGETS, key)
      ? KNOWN_BUDGETS[key as keyof typeof KNOWN_BUDGETS]
      : undefined;
    const window = windowFromBudget(known?.id ?? key, known?.label ?? labelFromKey(key), detail, {
      modelIds: known?.spendPool === "api" ? input.apiModelIds : undefined,
      spendPool: known?.spendPool,
    });
    if (window) windows.push(window);
  }
  return windows;
}

export interface MistralSubscriptionSummary {
  readonly planName?: string;
  readonly paygEnabled: boolean;
  readonly vibePaygEnabled: boolean;
}

export function mistralSubscriptionSummary(body: unknown): MistralSubscriptionSummary {
  const subscription = Option.getOrUndefined(decodeSubscription(body));
  const planName = subscription?.plan_name?.trim();
  return {
    ...(planName ? { planName } : {}),
    paygEnabled: subscription?.payg_enabled === true,
    vibePaygEnabled: subscription?.vibe_payg_enabled === true,
  };
}

/** Chat models from `GET /v1/models`. Alias rows (`id` different from `name`) are dropped. */
export function mistralModelsFromCatalog(body: unknown): ReadonlyArray<ServerProviderModel> {
  const catalog = Option.getOrUndefined(decodeCatalog(body));
  if (catalog?.data === undefined) return [];
  const models: ServerProviderModel[] = [];
  const seen = new Set<string>();
  for (const entry of catalog.data) {
    const model = Option.getOrUndefined(decodeModel(entry));
    if (model === undefined) continue;
    const id = model.id.trim();
    const name = model.name?.trim() || id;
    if (id.length === 0 || seen.has(id) || name !== id) continue;
    if (model.capabilities?.completion_chat !== true) continue;
    if (model.deprecation != null) continue;
    seen.add(id);
    models.push({
      slug: id,
      name,
      isCustom: false,
      capabilities: EMPTY_CAPABILITIES,
    });
  }
  return models;
}
