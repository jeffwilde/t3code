import { useNavigation } from "@react-navigation/native";
import type { EnvironmentId } from "@t3tools/contracts";
import { collectHttpQuotaSources } from "@t3tools/shared/usageLimits";
import { useGT, useLocale } from "gt-react-native";
import { use, useState } from "react";
import { Pressable, View } from "react-native";

import { ProviderIcon } from "../../components/ProviderIcon";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { NativeWorkspaceTabActivityContext } from "../../native/v5-workspace-context";
import { environmentPresentations } from "../../state/presentation";
import { useAtomValueWhileVisible } from "../home/home-route-visibility";
import {
  usageAgents,
  type AllowanceLabel,
  type ApiCreditValue,
  type UsageAgent,
  type UsageHostDifference,
  type UsageLine,
} from "./usageAgents";
import { formatDuration, formatPercentLeft } from "./usageNumbers";
import { usageProviderKind, useProviderColors } from "./usageProviders";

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

function Line({
  line,
  agent,
  color,
  now,
}: {
  readonly line: UsageLine;
  readonly agent: UsageAgent;
  readonly color: string;
  readonly now: number;
}) {
  const gt = useGT();
  const navigation = useNavigation();
  // "Set up" opens the agent page at its Billing section, where the key is set up.
  const openBilling = () =>
    navigation.navigate("SettingsAgentDetail", { agentKey: agent.agentKey, section: "billing" });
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
        <View className="gap-1.5">
          <View className="flex-row items-baseline justify-between gap-3">
            <Text className="text-sm text-foreground-muted">{allowanceName(line.label, gt)}</Text>
            <Value>{value}</Value>
          </View>
          {line.value.kind === "percent" ? (
            <View className="h-1.5 overflow-hidden rounded-full bg-subtle-strong">
              <View
                className="h-full rounded-full"
                style={{
                  width: `${Math.max(0, Math.min(100, line.value.left))}%`,
                  backgroundColor: color,
                }}
              />
            </View>
          ) : null}
          {resetsIn !== null || pace !== null ? (
            <View className="flex-row justify-between gap-3">
              <Text numberOfLines={1} className="text-xs tabular-nums text-foreground-muted">
                {resetsIn === null ? "" : gt`Resets in ${{ duration: resetsIn }}`}
              </Text>
              {pace === null ? null : (
                <Text numberOfLines={1} className="text-xs text-foreground-tertiary">
                  {pace}
                </Text>
              )}
            </View>
          ) : null}
        </View>
      );
    }
    case "top-up":
      return (
        <View className="flex-row items-baseline justify-between gap-3">
          <Text className="text-sm text-foreground-muted">{gt`Top-up credits`}</Text>
          <Value>{gt`${{ credits: line.credits }} credits left`}</Value>
        </View>
      );
    case "api": {
      const unknown = line.value.kind === "not-set-up" || line.value.kind === "not-available";
      return (
        <View className="flex-row items-baseline justify-between gap-3">
          <Text className="text-sm text-foreground-muted">{gt`API credit`}</Text>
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
        </View>
      );
    }
    case "not-available":
      return (
        <View className="flex-row items-baseline justify-between gap-3">
          <Text className="text-sm text-foreground-muted">{gt`Plan allowance`}</Text>
          {/* Say what is known: the agent keeps no allowance it reports, not that it failed. */}
          <Value muted>{gt`${{ agent: agent.label }} doesn't report it`}</Value>
        </View>
      );
  }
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

function AgentUsage({
  agent,
  color,
  now,
}: {
  readonly agent: UsageAgent;
  readonly color: string;
  readonly now: number;
}) {
  const gt = useGT();
  const navigation = useNavigation();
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
      <View className="gap-4 rounded-[24px] border-continuous bg-grouped-card p-4">
        {agent.signedOut ? (
          <Text
            accessibilityRole="link"
            className="text-sm text-foreground-muted"
            onPress={() => navigation.navigate("SettingsAgentDetail", { agentKey: agent.agentKey })}
          >
            {gt`Sign in to see usage`}
          </Text>
        ) : (
          // Each kind of line appears at most once per agent.
          agent.lines.map((line) => (
            <Line key={line.kind} line={line} agent={agent} color={color} now={now} />
          ))
        )}
        <DiffersByHost differs={agent.differs} />
      </View>
    </View>
  );
}

/**
 * Usage: numbers only. Each agent in a fixed order with its allowance and credit, the last known
 * values shown at once. Sign-in, keys and hosts are fixed on the agent's page, never here.
 */
export function UsageLimitsSection({
  now,
  selectedEnvironmentIds,
}: {
  readonly now: number;
  readonly selectedEnvironmentIds: ReadonlySet<EnvironmentId> | null;
  readonly wide?: boolean;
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
  const agents = usageAgents(selected, now, locale);
  const quotaSources = collectHttpQuotaSources(selected);
  const colors = useProviderColors();
  const colorOf = (driver: string) =>
    driver === "mistral" ? "#ff6b1a" : colors[usageProviderKind(driver) ?? "codex"];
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
    <View className="gap-6">
      {agents.map((agent) => (
        <AgentUsage key={agent.key} agent={agent} color={colorOf(agent.driver)} now={now} />
      ))}
      {quotaSources.map((source) => (
        <View key={source.key} className="gap-3">
          <Text className="px-1 text-base font-t3-medium text-foreground">{source.label}</Text>
          <View className="gap-3 rounded-[24px] border-continuous bg-grouped-card p-4">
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
