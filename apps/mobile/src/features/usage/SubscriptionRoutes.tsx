import { useNavigation } from "@react-navigation/native";
import type { LimitAccount } from "@t3tools/shared/usageLimits";
import { useGT } from "gt-react-native";
import { Pressable, View } from "react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { routeStateText } from "../settings/AgentRoutesSection";

/** Subscriptions with more than one way to pay; their other routes draw in their own card. */
export function accountsWithRoutes(accounts: readonly LimitAccount[]): readonly LimitAccount[] {
  return accounts.filter((account) => account.routes.length > 1);
}

/** Routes beyond the plan: their windows show in the subscription's "Ways to pay" card. */
export function cardRouteIds(accounts: readonly LimitAccount[]): ReadonlySet<string> {
  return new Set(
    accountsWithRoutes(accounts).flatMap((account) =>
      account.routes.filter((route) => route.kind !== "plan").map((route) => route.id),
    ),
  );
}

/**
 * One subscription's ways to pay, inside its Limits section: which one its agent uses, and what is
 * left of each. Tapping opens the agent, where a route is set up or chosen.
 */
export function SubscriptionRoutesCard({
  account,
  showAccount,
}: {
  readonly account: LimitAccount;
  /** The pool has several accounts, so the card names its own. */
  readonly showAccount: boolean;
}) {
  const gt = useGT();
  const navigation = useNavigation();
  const defaultRouteId =
    account.defaultRouteId ?? account.routes.find((route) => route.kind === "plan")?.id ?? "plan";
  const agentKey = account.routes.flatMap((route) => route.hosts)[0]?.instanceId ?? account.driver;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={gt`Ways to pay`}
      accessibilityHint={gt`Opens the agent, where you choose how it pays`}
      onPress={() => navigation.navigate("SettingsAgentDetail", { agentKey })}
      className="gap-3 rounded-[24px] bg-grouped-card p-4"
    >
      <View className="flex-row items-center justify-between gap-2">
        <Text className="text-sm font-t3-medium text-foreground">
          {showAccount && account.email
            ? gt`Ways to pay · ${{ account: account.email }}`
            : gt`Ways to pay`}
        </Text>
        <SymbolView name="chevron.right" size={14} tintColorClassName="accent-icon" />
      </View>
      {account.routes.map((route) => (
        <View key={route.id} className="gap-0.5">
          <Text className="text-base text-foreground">{route.label}</Text>
          <Text className="text-sm text-foreground-muted">
            {routeStateText(route, route.id === defaultRouteId, gt)}
          </Text>
        </View>
      ))}
    </Pressable>
  );
}
