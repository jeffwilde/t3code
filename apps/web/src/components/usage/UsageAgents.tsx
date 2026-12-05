import {
  agentsWithoutLimit,
  formatDuration,
  formatMoney,
  formatPercentLeft,
  formatTokenCount,
  usageAgents,
  type AllowanceLimit,
  type AllowanceLabel,
  type UsageForecast,
  type WeekUsage,
  type ApiCreditValue,
  type UsageAgent,
  type UsageHostDifference,
  type UsageLine,
} from "@t3tools/client-runtime/usage";
import { collectHttpQuotaSources, type LimitPresentations } from "@t3tools/shared/usageLimits";
import { Link } from "@tanstack/react-router";
import { ChevronDownIcon, ChevronUpIcon } from "lucide-react";
import { useGT, useLocale, useMessages } from "gt-react";
import { formatConjunctionList } from "@t3tools/client-runtime/fleet";
import { useState } from "react";

import { useMediaQuery } from "../../hooks/useMediaQuery";
import { ProviderInstanceIcon } from "../chat/ProviderInstanceIcon";

type Gt = ReturnType<typeof useGT>;

/** A value never wraps: it shrinks to fit its line instead. */
function Value({
  children,
  muted = false,
}: {
  readonly children: string;
  readonly muted?: boolean;
}) {
  return (
    <span
      className={
        muted
          ? "min-w-0 truncate text-right text-sm text-muted-foreground"
          : "min-w-0 truncate whitespace-nowrap text-right text-xs font-medium tabular-nums text-foreground sm:text-sm"
      }
    >
      {children}
    </span>
  );
}

export function allowanceName(label: AllowanceLabel, gt: Gt): string {
  switch (label) {
    case "5-hour":
      return gt`5-hour`;
    case "weekly":
      return gt`Weekly`;
    case "monthly":
      return gt`Monthly`;
    case "session":
      return gt`Session`;
    case "other":
      return gt`Plan allowance`;
  }
}

export function apiText(value: ApiCreditValue, gt: Gt): string {
  switch (value.kind) {
    case "left":
      return gt`${{ amount: value.text }} left`;
    case "included":
      return gt`${{ amount: value.text }} a month included`;
    case "percent-left":
      return gt`${{ percent: formatPercentLeft(value.percent) }} left`;
    case "not-set-up":
      return gt`Not set up`;
    case "not-available":
      return gt`Not available`;
  }
}

function Row({ label, children }: { readonly label: string; readonly children: React.ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-3">
      <span className="shrink-0 text-sm text-muted-foreground">{label}</span>
      {children}
    </div>
  );
}

/** "Runs out in about 5h, 4d 9h before reset", "Enough to last until reset", "Used up". */
export function forecastText(forecast: UsageForecast | null, gt: Gt): string | null {
  switch (forecast?.kind) {
    case "runs-out":
      return gt`Runs out in about ${{ in: formatDuration(forecast.inMs) }}, ${{ before: formatDuration(forecast.beforeResetMs) }} before reset`;
    case "lasts":
      return gt`Enough to last until reset`;
    case "used-up":
      return gt`Used up`;
    default:
      return null;
  }
}

const runsOut = (limit: AllowanceLimit) =>
  limit.forecast?.kind === "runs-out" || limit.forecast?.kind === "used-up";

/** The fill is neutral; it turns the warning colour only when the forecast says it runs out. */
function LimitBar({
  limit,
  className,
}: {
  readonly limit: AllowanceLimit;
  readonly className?: string;
}) {
  if (limit.value.kind !== "percent") return null;
  return (
    <div className={`h-1.5 overflow-hidden rounded-full bg-muted ${className ?? ""}`}>
      <div
        className={
          runsOut(limit)
            ? "h-full rounded-full bg-warning"
            : "h-full rounded-full bg-muted-foreground"
        }
        style={{ width: `${Math.max(0, Math.min(100, limit.value.left))}%` }}
      />
    </div>
  );
}

function limitValue(limit: AllowanceLimit, gt: Gt): string {
  return limit.value.kind === "percent"
    ? gt`${{ percent: formatPercentLeft(limit.value.left) }} left`
    : limit.value.kind === "amount"
      ? gt`${{ amount: limit.value.text }} left`
      : gt`Unlimited`;
}

function resetsText(limit: AllowanceLimit, now: number, gt: Gt): string | null {
  return limit.resetsAt !== null && limit.resetsAt > now
    ? gt`Resets in ${{ duration: formatDuration(limit.resetsAt - now) }}`
    : null;
}

function weekText(usage: WeekUsage | null, gt: Gt, locale: string): string {
  return usage === null
    ? gt`No use this week`
    : gt`${{ tokens: formatTokenCount(usage.totalTokens) }} tokens · ${{ cost: formatMoney(usage.costUsd, undefined, locale) }}`;
}

function lineLabel(line: UsageLine, gt: Gt): string {
  switch (line.kind) {
    case "allowance":
      return allowanceName(line.label, gt);
    case "included-usage":
      return gt`API usage included with plan`;
    case "limit-resets":
      return gt`Free limit resets`;
    case "api":
      return gt`API credit`;
    case "this-week":
      return gt`This week`;
  }
}

function lineValue(line: Exclude<UsageLine, { kind: "allowance" }>, gt: Gt, locale: string) {
  switch (line.kind) {
    case "included-usage":
      return gt`${{ amount: line.left }} left`;
    case "limit-resets":
      return gt`${{ count: line.available }} available`;
    case "api":
      return apiText(line.value, gt);
    case "this-week":
      return weekText(line.usage, gt, locale);
  }
}

/** The muted sentence under Codex's included usage and its free limit resets. */
export function lineNote(
  line: UsageLine,
  gt: Gt,
  locale: string,
  resolve: Parameters<typeof formatConjunctionList>[2],
): string | null {
  if (line.kind === "included-usage") return gt`Used at standard API rates. Doesn't reset.`;
  if (line.kind !== "limit-resets" || line.expiresAt.length === 0) return null;
  const format = new Intl.DateTimeFormat(locale, { month: "short", day: "numeric" });
  const dates = formatConjunctionList(
    line.expiresAt.map((time) => format.format(time)),
    locale,
    resolve,
  );
  return line.expiresAt.length === 1
    ? gt`Each refills the weekly limit once. Expires ${{ dates }}.`
    : gt`Each refills the weekly limit once. Expire ${{ dates }}.`;
}

function SetUpLink({ agent }: { readonly agent: UsageAgent }) {
  const gt = useGT();
  return (
    <Link
      to="/settings/providers"
      search={{ agent: agent.agentKey, section: "billing" }}
      className="text-sm font-medium text-primary hover:underline"
    >
      {gt`Set up`}
    </Link>
  );
}

function SignInLink({ agent }: { readonly agent: UsageAgent }) {
  const gt = useGT();
  return (
    <Link
      to="/settings/providers"
      search={{ agent: agent.agentKey, signIn: true }}
      className="text-sm font-medium text-primary hover:underline"
    >
      {gt({ context: "button" })`Sign in`}
    </Link>
  );
}

function Line({
  line,
  agent,
  now,
}: {
  readonly line: UsageLine;
  readonly agent: UsageAgent;
  readonly now: number;
}) {
  const gt = useGT();
  const locale = useLocale();
  const messages = useMessages();
  if (line.kind === "allowance") {
    const resetsIn = resetsText(line, now, gt);
    const forecast = forecastText(line.forecast, gt);
    return (
      <div className="flex flex-col gap-1.5">
        <Row label={allowanceName(line.label, gt)}>
          <Value>{limitValue(line, gt)}</Value>
        </Row>
        <LimitBar limit={line} />
        {/* The reset and the forecast wrap onto their own lines rather than being cut. */}
        {resetsIn !== null || forecast !== null ? (
          <div className="flex flex-wrap justify-between gap-x-3 gap-y-0.5 text-xs text-muted-foreground">
            <span className="tabular-nums">{resetsIn ?? ""}</span>
            {forecast === null ? null : (
              <span className={runsOut(line) ? "text-warning-foreground" : undefined}>
                {forecast}
              </span>
            )}
          </div>
        ) : null}
      </div>
    );
  }
  const note = lineNote(line, gt, locale, messages);
  const muted =
    (line.kind === "api" &&
      (line.value.kind === "not-set-up" || line.value.kind === "not-available")) ||
    (line.kind === "this-week" && line.usage === null);
  return (
    <div className="flex flex-col gap-0.5">
      <Row label={lineLabel(line, gt)}>
        <span className="flex min-w-0 items-baseline gap-2">
          <Value muted={muted}>{lineValue(line, gt, locale)}</Value>
          {line.kind === "api" && line.value.kind === "not-set-up" ? (
            <SetUpLink agent={agent} />
          ) : null}
        </span>
      </Row>
      {note === null ? null : <p className="text-xs text-muted-foreground">{note}</p>}
    </div>
  );
}

export function differenceText(difference: UsageHostDifference, gt: Gt): string {
  if (difference.kind === "api" && difference.api !== undefined)
    return gt`${{ host: difference.host }} · API credit · ${{ state: apiText(difference.api, gt) }}`;
  return gt`${{ host: difference.host }} · ${{ account: difference.account ?? "" }}`;
}

function DiffersByHost({ differs }: { readonly differs: readonly UsageHostDifference[] }) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  if (differs.length === 0) return null;
  return (
    <div className="flex flex-col gap-1">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
        className="flex items-center justify-between text-sm text-muted-foreground hover:text-foreground"
      >
        {gt`Differs by host`}
        {open ? <ChevronUpIcon className="size-3.5" /> : <ChevronDownIcon className="size-3.5" />}
      </button>
      {open
        ? differs.map((difference) => (
            <p
              key={`${difference.host}:${difference.kind}`}
              className="truncate text-sm text-muted-foreground"
            >
              {differenceText(difference, gt)}
            </p>
          ))
        : null}
    </div>
  );
}

function initials(email: string) {
  const [local = "", domain = ""] = email.split("@");
  return `${local[0] ?? ""}${domain[0] ?? ""}`.toUpperCase();
}

function AgentUsage({ agent, now }: { readonly agent: UsageAgent; readonly now: number }) {
  const gt = useGT();
  const chips = agent.accounts.length > 1 ? agent.accounts.filter((account) => account.email) : [];
  return (
    <section className="flex flex-col gap-2" aria-label={agent.label}>
      <h2 className="flex items-center gap-2 text-sm font-medium text-foreground">
        <ProviderInstanceIcon
          driverKind={agent.driver}
          displayName={agent.label}
          iconClassName="size-4 shrink-0"
        />
        <span className="truncate">{agent.label}</span>
        {chips.map((account) => (
          <span
            key={account.key}
            className="rounded-full bg-muted px-1.5 text-3xs font-semibold leading-4 text-foreground"
          >
            {initials(account.email!)}
          </span>
        ))}
      </h2>
      <div className="flex flex-col gap-3 rounded-2xl border bg-card px-4 py-2.5">
        {agent.signedOut ? (
          <Row label={gt`Not signed in`}>
            <SignInLink agent={agent} />
          </Row>
        ) : (
          // Each kind of line appears at most once per agent.
          agent.lines.map((line) => <Line key={line.kind} line={line} agent={agent} now={now} />)
        )}
        <DiffersByHost differs={agent.differs} />
      </div>
    </section>
  );
}

/** Wide screens: one row per limit, every agent on one screen. */
function LimitsTable({
  agents,
  now,
}: {
  readonly agents: readonly UsageAgent[];
  readonly now: number;
}) {
  const gt = useGT();
  const locale = useLocale();
  const messages = useMessages();
  return (
    <table className="w-full table-fixed border-separate border-spacing-0 rounded-2xl border bg-card text-sm">
      <colgroup>
        <col className="w-36" />
        <col className="w-24" />
        <col className="w-28" />
        <col className="w-[240px]" />
        <col className="w-28" />
        <col />
      </colgroup>
      <thead className="text-xs text-muted-foreground">
        <tr>
          {(
            [
              ["agent", gt`Agent`],
              ["limit", gt`Limit`],
              ["left", gt`Left`],
              ["bar", ""],
              ["resets", gt`Resets`],
              ["forecast", gt`Forecast`],
            ] as const
          ).map(([column, header]) => (
            <th key={column} scope="col" className="px-3 py-2 text-left font-normal">
              {header}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {agents.flatMap((agent) => {
          const rows: React.ReactNode[] = [];
          const agentCell = (first: boolean) => (
            // Every row names its agent, so no line stands without its provider.
            <td
              className={
                first
                  ? "truncate px-3 py-1.5 font-medium text-foreground"
                  : "truncate px-3 py-1.5 text-muted-foreground"
              }
            >
              <span className="flex items-center gap-2">
                <ProviderInstanceIcon
                  driverKind={agent.driver}
                  displayName={agent.label}
                  iconClassName="size-4 shrink-0"
                />
                <span className="truncate">{agent.label}</span>
              </span>
            </td>
          );
          const border = "border-t";
          if (agent.signedOut) {
            rows.push(
              <tr key={`${agent.key}:signed-out`} className={border}>
                {agentCell(true)}
                <td className="px-3 py-1.5 text-muted-foreground">{gt`Not signed in`}</td>
                <td colSpan={3} />
                <td className="px-3 py-1.5">
                  <SignInLink agent={agent} />
                </td>
              </tr>,
            );
            return rows;
          }
          agent.limits.forEach((limit, index) =>
            rows.push(
              <tr key={`${agent.key}:${limit.label}`}>
                {agentCell(index === 0)}
                <td className="px-3 py-1.5 text-muted-foreground">
                  {allowanceName(limit.label, gt)}
                </td>
                <td className="whitespace-nowrap px-3 py-1.5 font-medium tabular-nums">
                  {limitValue(limit, gt)}
                </td>
                <td className="px-3 py-1.5">
                  <LimitBar limit={limit} className="w-[240px]" />
                </td>
                <td className="whitespace-nowrap px-3 py-1.5 text-xs tabular-nums text-muted-foreground">
                  {resetsText(limit, now, gt) ?? ""}
                </td>
                <td
                  className={
                    runsOut(limit)
                      ? "px-3 py-1.5 text-xs text-warning-foreground"
                      : "px-3 py-1.5 text-xs text-muted-foreground"
                  }
                >
                  {forecastText(limit.forecast, gt) ?? ""}
                </td>
              </tr>,
            ),
          );
          agent.lines
            .filter(
              (line): line is Exclude<UsageLine, { kind: "allowance" }> =>
                line.kind !== "allowance",
            )
            .forEach((line) =>
              rows.push(
                <tr key={`${agent.key}:${line.kind}`}>
                  {agentCell(agent.limits.length === 0 && rows.length === 0)}
                  <td className="px-3 py-1.5 text-muted-foreground">{lineLabel(line, gt)}</td>
                  <td
                    colSpan={line.kind === "this-week" ? 2 : 1}
                    className="whitespace-nowrap px-3 py-1.5 font-medium tabular-nums"
                  >
                    {lineValue(line, gt, locale)}
                    {line.kind === "api" && line.value.kind === "not-set-up" ? (
                      <span className="ml-2">
                        <SetUpLink agent={agent} />
                      </span>
                    ) : null}
                  </td>
                  {line.kind === "this-week" ? null : <td />}
                  <td />
                  <td className="px-3 py-1.5 text-xs text-muted-foreground">
                    {lineNote(line, gt, locale, messages) ?? ""}
                  </td>
                </tr>,
              ),
            );
          return rows;
        })}
      </tbody>
    </table>
  );
}

/** "Mistral Vibe, OpenCode and Pi don't report a plan limit." under the last agent. */
function NoLimitNote({ agents }: { readonly agents: readonly UsageAgent[] }) {
  const gt = useGT();
  const locale = useLocale();
  const names = agentsWithoutLimit(agents);
  if (names.length === 0) return null;
  const list = new Intl.ListFormat(locale, { type: "conjunction" }).format(names);
  return (
    <p className="text-sm text-muted-foreground">
      {names.length === 1
        ? gt`${{ agent: list }} doesn't report a plan limit.`
        : gt`${{ agents: list }} don't report a plan limit.`}
    </p>
  );
}

/**
 * Usage: numbers only. Each agent in a fixed order with its limits and credit, the last known
 * values shown at once. From 840px one table; below it cards up to 600px wide. The phone shows
 * the same.
 */
export function UsageAgents({
  presentations,
  now,
  week,
}: {
  readonly presentations: LimitPresentations;
  readonly now: number;
  /** This week's tokens and cost by driver, from the Cost and Tokens data. */
  readonly week?: ReadonlyMap<string, WeekUsage>;
}) {
  const gt = useGT();
  const locale = useLocale();
  const wide = useMediaQuery("(min-width: 840px)");
  const agents = usageAgents(presentations, now, locale, week);
  const quotaSources = collectHttpQuotaSources(presentations);
  if (agents.length === 0 && quotaSources.length === 0) {
    return (
      <p className="py-12 text-center text-sm text-muted-foreground">
        {presentations.size === 0
          ? gt`Select an environment to see limits.`
          : gt`No provider on the selected environments reports subscription limits.`}
      </p>
    );
  }
  return (
    <div className="flex flex-col gap-4">
      {wide ? (
        <LimitsTable agents={agents} now={now} />
      ) : (
        <div className="mx-auto flex w-full max-w-[600px] flex-col gap-4">
          {agents.map((agent) => (
            <AgentUsage key={agent.key} agent={agent} now={now} />
          ))}
        </div>
      )}
      <NoLimitNote agents={agents} />
      {quotaSources.map((source) => (
        <section key={source.key} className="flex flex-col gap-2" aria-label={source.label}>
          <h2 className="text-sm font-medium text-foreground">{source.label}</h2>
          <div className="flex flex-col gap-3 rounded-2xl border bg-card px-4 py-2.5">
            {source.quotaAccounts?.flatMap((account) =>
              account.windows.map((window) => (
                <Row
                  key={`${account.id}:${window.id}`}
                  label={`${account.label} · ${window.label}`}
                >
                  <Value>
                    {gt`${{ percent: formatPercentLeft(100 - Math.max(0, Math.min(100, window.usedPercent))) }} left`}
                  </Value>
                </Row>
              )),
            )}
          </div>
        </section>
      ))}
    </div>
  );
}
