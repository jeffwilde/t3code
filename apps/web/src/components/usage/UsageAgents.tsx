import {
  formatDuration,
  formatPercentLeft,
  usageAgents,
  type AllowanceLabel,
  type ApiCreditValue,
  type UsageAgent,
  type UsageHostDifference,
  type UsageLine,
} from "@t3tools/client-runtime/usage";
import { collectHttpQuotaSources, type LimitPresentations } from "@t3tools/shared/usageLimits";
import { Link } from "@tanstack/react-router";
import { ChevronDownIcon, ChevronUpIcon } from "lucide-react";
import { useGT, useLocale } from "gt-react";
import { useState } from "react";

import { ProviderInstanceIcon } from "../chat/ProviderInstanceIcon";
import { barColor } from "./UsageLimits";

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
  switch (line.kind) {
    case "allowance": {
      const value =
        line.value.kind === "percent"
          ? gt`${{ percent: formatPercentLeft(line.value.left) }} left`
          : line.value.kind === "amount"
            ? gt`${{ amount: line.value.text }} left`
            : gt`Unlimited`;
      const resetsIn =
        line.resetsAt !== null && line.resetsAt > now ? formatDuration(line.resetsAt - now) : null;
      const pace =
        line.pace === "under" ? gt`Under pace` : line.pace === "ahead" ? gt`Ahead of pace` : null;
      return (
        <div className="flex flex-col gap-1.5">
          <Row label={allowanceName(line.label, gt)}>
            <Value>{value}</Value>
          </Row>
          {line.value.kind === "percent" ? (
            <div className="h-1.5 overflow-hidden rounded-full bg-muted">
              <div
                className="h-full rounded-full"
                style={{
                  width: `${Math.max(0, Math.min(100, line.value.left))}%`,
                  backgroundColor: barColor(agent.driver),
                }}
              />
            </div>
          ) : null}
          {resetsIn !== null || pace !== null ? (
            <div className="flex justify-between gap-3 text-xs text-muted-foreground">
              <span className="truncate tabular-nums">
                {resetsIn === null ? "" : gt`Resets in ${{ duration: resetsIn }}`}
              </span>
              {pace === null ? null : <span className="truncate">{pace}</span>}
            </div>
          ) : null}
        </div>
      );
    }
    case "top-up":
      return (
        <Row label={gt`Top-up credits`}>
          <Value>{gt`${{ credits: line.credits }} credits left`}</Value>
        </Row>
      );
    case "api": {
      const unknown = line.value.kind === "not-set-up" || line.value.kind === "not-available";
      return (
        <Row label={gt`API credit`}>
          <span className="flex min-w-0 items-baseline gap-2">
            <Value muted={unknown}>{apiText(line.value, gt)}</Value>
            {line.value.kind === "not-set-up" ? (
              <Link
                to="/settings/providers"
                search={{ agent: agent.agentKey, section: "billing" }}
                className="text-sm font-medium text-primary hover:underline"
              >
                {gt`Set up`}
              </Link>
            ) : null}
          </span>
        </Row>
      );
    }
    case "not-available":
      return (
        <Row label={gt`Plan allowance`}>
          {/* Say what is known: the agent keeps no allowance it reports, not that it failed. */}
          <Value muted>{gt`${{ agent: agent.label }} doesn't report it`}</Value>
        </Row>
      );
  }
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
      <div className="flex flex-col gap-4 rounded-xl border bg-card p-4">
        {agent.signedOut ? (
          <Link
            to="/settings/providers"
            search={{ agent: agent.agentKey }}
            className="text-sm text-muted-foreground hover:text-foreground"
          >
            {gt`Sign in to see usage`}
          </Link>
        ) : (
          // Each kind of line appears at most once per agent.
          agent.lines.map((line) => <Line key={line.kind} line={line} agent={agent} now={now} />)
        )}
        <DiffersByHost differs={agent.differs} />
      </div>
    </section>
  );
}

/**
 * Usage: numbers only. Each agent in a fixed order with its allowance and credit, the last known
 * values shown at once. Sign-in, keys and hosts are fixed on the agent's page, never here. The
 * phone shows the same.
 */
export function UsageAgents({
  presentations,
  now,
}: {
  readonly presentations: LimitPresentations;
  readonly now: number;
}) {
  const gt = useGT();
  const locale = useLocale();
  const agents = usageAgents(presentations, now, locale);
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
    <div className="grid gap-6 sm:grid-cols-2">
      {agents.map((agent) => (
        <AgentUsage key={agent.key} agent={agent} now={now} />
      ))}
      {quotaSources.map((source) => (
        <section key={source.key} className="flex flex-col gap-2" aria-label={source.label}>
          <h2 className="text-sm font-medium text-foreground">{source.label}</h2>
          <div className="flex flex-col gap-3 rounded-xl border bg-card p-4">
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
