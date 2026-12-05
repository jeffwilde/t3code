import { useNavigation } from "@react-navigation/native";
import type { EnvironmentId } from "@t3tools/contracts";
import { collectHttpQuotaSources } from "@t3tools/shared/usageLimits";
import { formatConjunctionList } from "@t3tools/client-runtime/fleet";
import { useGT, useLocale, useMessages } from "gt-react-native";
import { use, useState, type ReactNode } from "react";
import { Pressable, useWindowDimensions, View } from "react-native";

import { ProviderIcon } from "../../components/ProviderIcon";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { NativeWorkspaceTabActivityContext } from "../../native/v5-workspace-context";
import { environmentPresentations } from "../../state/presentation";
import { useAtomValueWhileVisible } from "../home/home-route-visibility";
import {
  agentsWithoutLimit,
  usageAgents,
  type AllowanceLimit,
  type AllowanceLabel,
  type UsageForecast,
  type WeekUsage,
  type ApiCreditValue,
  type UsageAgent,
  type UsageHostDifference,
  type UsageLine,
} from "./usageAgents";
import { formatDuration, formatMoney, formatPercentLeft, formatTokenCount } from "./usageNumbers";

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
    <Text
      numberOfLines={1}
      adjustsFontSizeToFit
      minimumFontScale={0.6}
      className={
        muted
          ? "shrink text-right text-sm text-foreground-muted"
          : "shrink text-right text-base font-t3-medium tabular-nums text-foreground"
      }
    >
      {children}
    </Text>
  );
}

function allowanceName(label: AllowanceLabel, gt: Gt): string {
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

function apiText(value: ApiCreditValue, gt: Gt): string {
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

/** The fill is neutral; it turns the warning colour only when the forecast says it runs out. */
function LimitBar({ limit, width }: { readonly limit: AllowanceLimit; readonly width?: number }) {
  if (limit.value.kind !== "percent") return null;
  const runsOut = limit.forecast?.kind === "runs-out" || limit.forecast?.kind === "used-up";
  return (
    <View
      className="h-1.5 overflow-hidden rounded-full bg-subtle-strong"
      style={width === undefined ? undefined : { width }}
    >
      <View
        className={
          runsOut ? "h-full rounded-full bg-warning" : "h-full rounded-full bg-foreground-muted"
        }
        style={{ width: `${Math.max(0, Math.min(100, limit.value.left))}%` }}
      />
    </View>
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

/** A label and its value on one baseline. */
/** "Dec 14 and Dec 28", in the device's language. */
function expiryDates(
  times: readonly number[],
  locale: string,
  messages: ReturnType<typeof useMessages>,
) {
  const format = new Intl.DateTimeFormat(locale, { month: "short", day: "numeric" });
  return formatConjunctionList(
    times.map((time) => format.format(time)),
    locale,
    messages,
  );
}

/** The muted sentence under Codex's included usage and its free limit resets. */
function lineNote(
  line: UsageLine,
  gt: Gt,
  locale: string,
  messages: ReturnType<typeof useMessages>,
): string | null {
  if (line.kind === "included-usage") return gt`Used at standard API rates. Doesn't reset.`;
  if (line.kind !== "limit-resets" || line.expiresAt.length === 0) return null;
  const dates = expiryDates(line.expiresAt, locale, messages);
  return line.expiresAt.length === 1
    ? gt`Each refills the weekly limit once. Expires ${{ dates }}.`
    : gt`Each refills the weekly limit once. Expire ${{ dates }}.`;
}

function Row({ label, children }: { readonly label: string; readonly children: ReactNode }) {
  return (
    <View className="flex-row items-baseline justify-between gap-3">
      <Text className="text-sm leading-5 text-foreground-muted">{label}</Text>
      {children}
    </View>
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
  const navigation = useNavigation();
  // "Set up" opens the agent page at its Billing section, where the key is set up.
  const openBilling = () =>
    navigation.navigate("SettingsAgentDetail", { agentKey: agent.agentKey, section: "billing" });
  switch (line.kind) {
    case "allowance": {
      const resetsIn = resetsText(line, now, gt);
      const forecast = forecastText(line.forecast, gt);
      return (
        <View className="gap-1.5">
          <Row label={allowanceName(line.label, gt)}>
            <Value>{limitValue(line, gt)}</Value>
          </Row>
          <LimitBar limit={line} />
          {resetsIn !== null || forecast !== null ? (
            <View className="flex-row justify-between gap-3">
              <Text numberOfLines={1} className="text-xs tabular-nums text-foreground-muted">
                {resetsIn ?? ""}
              </Text>
              {forecast === null ? null : (
                <Text
                  numberOfLines={1}
                  className={
                    line.forecast?.kind === "runs-out"
                      ? "shrink text-xs text-warning-foreground"
                      : "shrink text-xs text-foreground-tertiary"
                  }
                >
                  {forecast}
                </Text>
              )}
            </View>
          ) : null}
        </View>
      );
    }
    case "included-usage":
      return (
        <View className="gap-0.5">
          <Row label={gt`API usage included with plan`}>
            <Value>{gt`${{ amount: line.left }} left`}</Value>
          </Row>
          <Text className="text-xs text-foreground-tertiary">
            {lineNote(line, gt, locale, messages)}
          </Text>
        </View>
      );
    case "limit-resets": {
      const note = lineNote(line, gt, locale, messages);
      return (
        <View className="gap-0.5">
          <Row label={gt`Free limit resets`}>
            <Value>{gt`${{ count: line.available }} available`}</Value>
          </Row>
          {note === null ? null : <Text className="text-xs text-foreground-tertiary">{note}</Text>}
        </View>
      );
    }
    case "api": {
      const unknown = line.value.kind === "not-set-up" || line.value.kind === "not-available";
      return (
        <Row label={gt`API credit`}>
          <View className="min-w-0 shrink flex-row items-baseline gap-2">
            <Value muted={unknown}>{apiText(line.value, gt)}</Value>
            {line.value.kind === "not-set-up" ? (
              <Text
                accessibilityRole="link"
                className="text-sm font-t3-medium text-primary"
                onPress={openBilling}
              >
                {gt`Set up`}
              </Text>
            ) : null}
          </View>
        </Row>
      );
    }
    case "this-week":
      return (
        <Row label={gt`This week`}>
          <Value muted={line.usage === null}>{weekText(line.usage, gt, locale)}</Value>
        </Row>
      );
  }
}

/** Not signed in on any host: the place stays, with the way to fix it. */
function SignedOut({ agent }: { readonly agent: UsageAgent }) {
  const gt = useGT();
  const navigation = useNavigation();
  return (
    <Row label={gt`Not signed in`}>
      <Text
        accessibilityRole="link"
        className="text-sm font-t3-medium text-primary"
        onPress={() =>
          navigation.navigate("SettingsAgentDetail", { agentKey: agent.agentKey, signIn: true })
        }
      >
        {gt({ context: "button" })`Sign in`}
      </Text>
    </Row>
  );
}

function differenceText(difference: UsageHostDifference, gt: Gt): string {
  if (difference.kind === "api" && difference.api !== undefined)
    return gt`${{ host: difference.host }} · API credit · ${{ state: apiText(difference.api, gt) }}`;
  return gt`${{ host: difference.host }} · ${{ account: difference.account ?? "" }}`;
}

function DiffersByHost({ differs }: { readonly differs: readonly UsageHostDifference[] }) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  if (differs.length === 0) return null;
  return (
    <View className="gap-1">
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        onPress={() => setOpen((value) => !value)}
        className="min-h-11 flex-row items-center justify-between active:opacity-60"
      >
        <Text className="text-sm text-foreground-muted">{gt`Differs by host`}</Text>
        <SymbolView
          name={open ? "chevron.up" : "chevron.down"}
          size={12}
          tintColorClassName="accent-icon-muted"
        />
      </Pressable>
      {open
        ? differs.map((difference) => (
            <Text
              key={`${difference.host}:${difference.kind}`}
              numberOfLines={1}
              className="text-sm text-foreground-muted"
            >
              {differenceText(difference, gt)}
            </Text>
          ))
        : null}
    </View>
  );
}

function initials(email: string) {
  const [local = "", domain = ""] = email.split("@");
  return `${local[0] ?? ""}${domain[0] ?? ""}`.toUpperCase();
}

function AgentUsage({ agent, now }: { readonly agent: UsageAgent; readonly now: number }) {
  const chips = agent.accounts.length > 1 ? agent.accounts.filter((account) => account.email) : [];
  return (
    <View className="gap-3">
      <View className="flex-row items-center gap-2 px-1">
        <ProviderIcon provider={agent.driver} size={18} />
        <Text className="min-w-0 shrink text-base font-t3-medium text-foreground" numberOfLines={1}>
          {agent.label}
        </Text>
        {chips.map((account) => (
          <View key={account.key} className="rounded-full bg-subtle-strong px-1.5 py-0.5">
            <Text className="text-[10px] font-t3-bold text-foreground">
              {initials(account.email!)}
            </Text>
          </View>
        ))}
      </View>
      <View className="gap-3 rounded-[16px] border-continuous bg-grouped-card px-4 py-2.5">
        {agent.signedOut ? (
          <SignedOut agent={agent} />
        ) : (
          // Each kind of line appears at most once per agent.
          agent.lines.map((line) => <Line key={line.kind} line={line} agent={agent} now={now} />)
        )}
        <DiffersByHost differs={agent.differs} />
      </View>
    </View>
  );
}

/** Column widths of the wide table, in dp; the bar is fixed so rows line up. */
const TABLE = { agent: 132, limit: 84, left: 76, resets: 108, gap: 16 } as const;
/** The bar column: 240dp once the screen has room for it, half that on an unfolded Fold. */
export const barWidth = (screenWidth: number) => (screenWidth >= 840 ? 240 : 120);

type TableRow =
  | { readonly agent: UsageAgent; readonly key: string; readonly kind: "signed-out" }
  | {
      readonly agent: UsageAgent;
      readonly key: string;
      readonly kind: "limit";
      readonly limit: AllowanceLimit;
    }
  | {
      readonly agent: UsageAgent;
      readonly key: string;
      readonly kind: "line";
      readonly line: UsageLine;
    };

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
  const { width } = useWindowDimensions();
  const bar = barWidth(width);
  const header = (label: string, columnWidth?: number) => (
    <Text
      numberOfLines={1}
      className="text-xs text-foreground-muted"
      style={columnWidth === undefined ? { flex: 1 } : { width: columnWidth }}
    >
      {label}
    </Text>
  );
  const rows = agents.flatMap((agent): TableRow[] => {
    if (agent.signedOut)
      return [{ agent, key: `${agent.key}:signed-out`, kind: "signed-out" as const }];
    const limits = agent.limits.map((limit) => ({
      agent,
      key: `${agent.key}:${limit.label}`,
      kind: "limit" as const,
      limit,
    }));
    const others = agent.lines
      .filter((line) => line.kind !== "allowance")
      .map((line) => ({ agent, key: `${agent.key}:${line.kind}`, kind: "line" as const, line }));
    return [...limits, ...others];
  });
  return (
    <View className="gap-0 rounded-[16px] border-continuous bg-grouped-card px-4 py-2">
      <View className="flex-row items-center py-2" style={{ gap: TABLE.gap }}>
        {header(gt`Agent`, TABLE.agent)}
        {header(gt`Limit`, TABLE.limit)}
        {header(gt`Left`, TABLE.left)}
        <View style={{ width: bar }} />
        {header(gt`Resets`, TABLE.resets)}
        {header(gt`Forecast`)}
      </View>
      {rows.map((row, index) => {
        const first = index === 0 || rows[index - 1]!.agent !== row.agent;
        const label =
          row.kind === "limit"
            ? allowanceName(row.limit.label, gt)
            : row.kind === "signed-out"
              ? gt`Not signed in`
              : row.line.kind === "included-usage"
                ? gt`API usage included with plan`
                : row.line.kind === "limit-resets"
                  ? gt`Free limit resets`
                  : row.line.kind === "api"
                    ? gt`API credit`
                    : gt`This week`;
        const value =
          row.kind === "limit"
            ? limitValue(row.limit, gt)
            : row.kind === "signed-out"
              ? ""
              : row.line.kind === "included-usage"
                ? gt`${{ amount: row.line.left }} left`
                : row.line.kind === "limit-resets"
                  ? gt`${{ count: row.line.available }} available`
                  : row.line.kind === "api"
                    ? apiText(row.line.value, gt)
                    : row.line.kind === "this-week"
                      ? weekText(row.line.usage, gt, locale)
                      : "";
        const forecast =
          row.kind === "limit"
            ? forecastText(row.limit.forecast, gt)
            : row.kind === "line"
              ? lineNote(row.line, gt, locale, messages)
              : null;
        return (
          <View
            key={row.key}
            className={
              first && index > 0
                ? "flex-row items-center border-t border-separator py-2"
                : "flex-row items-center py-2"
            }
            style={{ gap: TABLE.gap }}
          >
            {/* Every row names its agent, so no line stands without its provider. */}
            <View className="flex-row items-center gap-2" style={{ width: TABLE.agent }}>
              <ProviderIcon provider={row.agent.driver} size={16} />
              <Text
                numberOfLines={1}
                className={
                  first
                    ? "shrink text-sm font-t3-medium text-foreground"
                    : "shrink text-sm text-foreground-muted"
                }
              >
                {row.agent.label}
              </Text>
            </View>
            <Text
              numberOfLines={1}
              className="text-sm text-foreground-muted"
              style={{ width: TABLE.limit }}
            >
              {label}
            </Text>
            {row.kind === "signed-out" ? (
              <View style={{ width: TABLE.left }} />
            ) : (
              <Text
                numberOfLines={1}
                adjustsFontSizeToFit
                minimumFontScale={0.6}
                className="text-sm font-t3-medium tabular-nums text-foreground"
                style={{
                  width:
                    row.kind === "line" && row.line.kind === "this-week"
                      ? TABLE.left + bar + TABLE.gap
                      : TABLE.left,
                }}
              >
                {value}
              </Text>
            )}
            {row.kind === "limit" ? (
              <LimitBar limit={row.limit} width={bar} />
            ) : row.kind === "line" && row.line.kind === "this-week" ? null : (
              <View style={{ width: bar }} />
            )}
            <Text
              numberOfLines={1}
              className="text-xs tabular-nums text-foreground-muted"
              style={{ width: TABLE.resets }}
            >
              {row.kind === "limit" ? (resetsText(row.limit, now, gt) ?? "") : ""}
            </Text>
            {row.kind === "signed-out" ? (
              <SignInLink agent={row.agent} />
            ) : (
              <Text
                numberOfLines={2}
                className={
                  row.kind === "limit" && row.limit.forecast?.kind === "runs-out"
                    ? "flex-1 text-xs text-warning-foreground"
                    : "flex-1 text-xs text-foreground-tertiary"
                }
              >
                {forecast ?? ""}
              </Text>
            )}
          </View>
        );
      })}
    </View>
  );
}

function SignInLink({ agent }: { readonly agent: UsageAgent }) {
  const gt = useGT();
  const navigation = useNavigation();
  return (
    <Text
      accessibilityRole="link"
      className="flex-1 text-sm font-t3-medium text-primary"
      onPress={() =>
        navigation.navigate("SettingsAgentDetail", { agentKey: agent.agentKey, signIn: true })
      }
    >
      {gt({ context: "button" })`Sign in`}
    </Text>
  );
}

/** "Mistral Vibe, OpenCode and Pi don't report a plan limit." under the last agent. */
function NoLimitNote({ agents }: { readonly agents: readonly UsageAgent[] }) {
  const gt = useGT();
  const locale = useLocale();
  const messages = useMessages();
  const names = agentsWithoutLimit(agents);
  if (names.length === 0) return null;
  const list = formatConjunctionList(names, locale, messages);
  return (
    <Text className="px-1 text-sm text-foreground-muted">
      {names.length === 1
        ? gt`${{ agent: list }} doesn't report a plan limit.`
        : gt`${{ agents: list }} don't report a plan limit.`}
    </Text>
  );
}

/**
 * Usage: numbers only. Each agent in a fixed order with its limits and credit, the last known
 * values shown at once. Wide screens get one table; phones get cards up to 600dp wide.
 */
export function UsageLimitsSection({
  now,
  selectedEnvironmentIds,
  wide = false,
  week,
}: {
  readonly now: number;
  readonly selectedEnvironmentIds: ReadonlySet<EnvironmentId> | null;
  readonly wide?: boolean;
  /** This week's tokens and cost by driver, from the Cost and Tokens data. */
  readonly week?: ReadonlyMap<string, WeekUsage>;
}) {
  const gt = useGT();
  const locale = useLocale();
  const presentations = useAtomValueWhileVisible(
    environmentPresentations.presentationsWithProvidersAtom,
    use(NativeWorkspaceTabActivityContext)?.active ?? true,
  );
  const selected =
    selectedEnvironmentIds === null
      ? presentations
      : new Map([...presentations].filter(([id]) => selectedEnvironmentIds.has(id)));
  const agents = usageAgents(selected, now, locale, week);
  const quotaSources = collectHttpQuotaSources(selected);
  if (agents.length === 0 && quotaSources.length === 0) {
    return (
      <Text className="py-12 text-center text-base text-foreground-muted">
        {selected.size === 0
          ? gt`Select an environment to see limits.`
          : gt`No provider on the selected environments reports subscription limits.`}
      </Text>
    );
  }
  return (
    <View className={wide ? "gap-4" : "w-full max-w-[600px] gap-4 self-center"}>
      {wide ? (
        <LimitsTable agents={agents} now={now} />
      ) : (
        agents.map((agent) => <AgentUsage key={agent.key} agent={agent} now={now} />)
      )}
      <NoLimitNote agents={agents} />
      {quotaSources.map((source) => (
        <View key={source.key} className="gap-3">
          <Text className="px-1 text-base font-t3-medium text-foreground">{source.label}</Text>
          <View className="gap-3 rounded-[16px] border-continuous bg-grouped-card px-4 py-2.5">
            {source.quotaAccounts?.flatMap((account) =>
              account.windows.map((window) => (
                <View key={`${account.id}:${window.id}`} className="flex-row justify-between gap-3">
                  <Text numberOfLines={1} className="shrink text-sm text-foreground-muted">
                    {account.label} · {window.label}
                  </Text>
                  <Value>
                    {gt`${{ percent: formatPercentLeft(100 - Math.max(0, Math.min(100, window.usedPercent))) }} left`}
                  </Value>
                </View>
              )),
            )}
          </View>
        </View>
      ))}
    </View>
  );
}
