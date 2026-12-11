import type { ServerProviderUsageWindow } from "@t3tools/contracts";
import { INCLUDED_API_ROUTE_ID } from "@t3tools/provider-core/server/includedApiKey";
import { clampPercent } from "@t3tools/provider-core/server/usageLimits";
import * as Schema from "effect/Schema";

/**
 * The OpenAI API credit a ChatGPT plan bundles, for the organization the plan links.
 *
 * OpenAI shows the balance only on its billing pages; no API or admin key reports it. A person
 * (or an agent in a signed-in browser) captures those pages, `parseOpenAiBillingCapture` turns the
 * text into an anchor, and between captures the balance is the anchor's balance minus what
 * `GET /v1/organization/costs` has spent since the anchor's reading.
 */

export const OPENAI_CREDIT_LABEL = "API credit balance";
/** The organization the plan links, as the billing page names it. Any other page is refused. */
export const OPENAI_CREDIT_ORGANIZATION = "Robo";
export const OPENAI_CREDIT_ANCHOR_FILE = "openai-api-credit.json";

export const OpenAiCreditAnchor = Schema.Struct({
  schemaVersion: Schema.Literal(1),
  organization: Schema.String,
  label: Schema.String,
  /** What the available grants started with, in US dollars. */
  limit: Schema.Number,
  /** What the billing page showed at `readAt`, in US dollars. */
  remaining: Schema.Number,
  /** When the next grant expires. The page gives a date only, read as that day in UTC. */
  expiresAt: Schema.optional(Schema.String),
  /** When the grant was received. */
  periodStart: Schema.optional(Schema.String),
  readAt: Schema.String,
  /** What the organization had spent from the start of `readAt`'s UTC day until `readAt`. */
  spendMark: Schema.Number,
});
export type OpenAiCreditAnchor = typeof OpenAiCreditAnchor.Type;

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

const usd = (text: string): number | undefined => {
  const value = Number(text.replaceAll(",", ""));
  return Number.isFinite(value) ? value : undefined;
};

/** "Dec 30, 2026" to 2026-12-30T00:00:00.000Z. */
function pageDate(text: string): string | undefined {
  const match = /([A-Za-z]{3})[a-z]*\.? (\d{1,2}), (\d{4})/.exec(text);
  if (match === null) return undefined;
  const month = MONTHS.indexOf(match[1]!.toLowerCase());
  if (month === -1) return undefined;
  // @effect-diagnostics-next-line globalDate:off - A billing page date has no time of day.
  return new Date(Date.UTC(Number(match[3]), month, Number(match[2]))).toISOString();
}

export type OpenAiCaptureResult =
  | { readonly ok: true; readonly anchor: Omit<OpenAiCreditAnchor, "spendMark"> }
  | { readonly ok: false; readonly reason: string };

/**
 * The overview page's text and, when given, the credit-grants page's text. Anything that is not
 * the expected organization, or whose amounts do not make sense, yields no number.
 */
export function parseOpenAiBillingCapture(input: {
  readonly overview: string;
  readonly grants?: string | undefined;
  readonly readAt: string;
}): OpenAiCaptureResult {
  const organization = /organi[sz]ation "([^"]+)"/i.exec(input.overview)?.[1];
  if (organization !== OPENAI_CREDIT_ORGANIZATION) {
    return {
      ok: false,
      reason: `The page names organization ${organization ?? "(none)"}, not ${OPENAI_CREDIT_ORGANIZATION}.`,
    };
  }
  const balance = /API credit balance\s*\$([\d,]+(?:\.\d{1,2})?)/i.exec(input.overview)?.[1];
  const remaining = balance === undefined ? undefined : usd(balance);
  if (remaining === undefined)
    return { ok: false, reason: "The page shows no API credit balance." };

  const expires = /Next expiration:\s*\$[\d,.]+ on ([A-Za-z]{3,9} \d{1,2}, \d{4})/i.exec(
    input.overview,
  )?.[1];
  const expiresAt = expires === undefined ? undefined : pageDate(expires);

  // "Nov 30, 2026  Available  $500.00 / $500.00    Dec 30, 2026"
  let limit = remaining;
  let periodStart: string | undefined;
  if (input.grants !== undefined) {
    let available = 0;
    for (const line of input.grants.split("\n")) {
      const row = /^([A-Za-z]{3,9} \d{1,2}, \d{4})\s+Available\s+\$([\d,.]+) \/ \$([\d,.]+)/.exec(
        line.trim(),
      );
      if (row === null) continue;
      const total = usd(row[3]!);
      if (total === undefined) continue;
      available += total;
      const received = pageDate(row[1]!);
      if (received !== undefined && (periodStart === undefined || received < periodStart)) {
        periodStart = received;
      }
    }
    if (available > 0) limit = available;
  }
  if (remaining > limit) {
    return { ok: false, reason: "The balance on the page is larger than the grants it lists." };
  }
  return {
    ok: true,
    anchor: {
      schemaVersion: 1,
      organization,
      label: OPENAI_CREDIT_LABEL,
      limit,
      remaining,
      ...(expiresAt === undefined ? {} : { expiresAt }),
      ...(periodStart === undefined ? {} : { periodStart }),
      readAt: input.readAt,
    },
  };
}

/** Midnight UTC on the day of an instant: where the cost reports are asked to start. */
export function utcDayStart(instant: string): Date {
  const at = Date.parse(instant);
  // @effect-diagnostics-next-line globalDate:off - UTC day bounds of a given instant.
  return new Date(Math.floor(at / 86_400_000) * 86_400_000);
}

/**
 * The line the Codex card shows. With the spend since the day of the reading it is an estimate,
 * `anchor.remaining` minus what was spent after the reading; without it, the reading as it stands.
 */
export function openAiCreditWindow(input: {
  readonly anchor: OpenAiCreditAnchor;
  /** Spend from `utcDayStart(anchor.readAt)` until now, or undefined when it cannot be read. */
  readonly spentSinceDayStart: number | undefined;
}): ServerProviderUsageWindow {
  const { anchor } = input;
  const spentAfterReading =
    input.spentSinceDayStart === undefined
      ? 0
      : Math.max(0, input.spentSinceDayStart - anchor.spendMark);
  const remaining = Math.max(0, Math.round((anchor.remaining - spentAfterReading) * 100) / 100);
  const used = Math.max(0, anchor.limit - remaining);
  const expiresAt = anchor.expiresAt;
  const windowMins =
    expiresAt !== undefined && anchor.periodStart !== undefined
      ? Math.round((Date.parse(expiresAt) - Date.parse(anchor.periodStart)) / 60_000)
      : undefined;
  return {
    id: INCLUDED_API_ROUTE_ID,
    routeId: INCLUDED_API_ROUTE_ID,
    kind: "monthly",
    label: anchor.label,
    usedPercent: anchor.limit > 0 ? clampPercent((used / anchor.limit) * 100) : 0,
    meter: "amount",
    remainingAmount: remaining,
    allowanceAmount: anchor.limit,
    currency: "USD",
    ...(expiresAt === undefined ? {} : { resetsAt: expiresAt }),
    ...(windowMins !== undefined && windowMins > 0 ? { windowDurationMins: windowMins } : {}),
  };
}
