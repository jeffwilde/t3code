import { useNavigation } from "@react-navigation/native";
import { providerClients } from "@t3tools/client-runtime/provider-clients";
import type { LimitAccount } from "@t3tools/shared/usageLimits";
import { useGT } from "gt-react-native";
import { Pressable, View } from "react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { routeStateText } from "../settings/AgentRoutesSection";

/** Subscriptions with more than one way to pay. */
export function accountsWithRoutes(accounts: readonly LimitAccount[]): readonly LimitAccount[] {
  return accounts.filter((account) => account.routes.some(isReportedExtraRoute));
}

/** A way to pay beyond the plan that a host reports; an older server's implied one stays a card. */
const isReportedExtraRoute = (route: LimitAccount["routes"][number]) =>
  route.kind !== "plan" && route.setup.state !== "unreported";

/** Routes beyond the plan: each draws once, as a line of its subscription, not as a pool card. */
export function cardRouteIds(accounts: readonly LimitAccount[]): ReadonlySet<string> {
  return new Set(
    accountsWithRoutes(accounts).flatMap((account) =>
      account.routes.filter(isReportedExtraRoute).map((route) => route.id),
    ),
  );
}

/**
 * The API credit a subscription bundles, read-only inside its Limits section, with one link to
 * the agent where it is set up and chosen.
 */
export function SubscriptionRouteLines({
  account,
  color,
}: {
  readonly account: LimitAccount;
  readonly color: string;
}) {
  const gt = useGT();
  const navigation = useNavigation();
  const paying =
    account.defaultRouteId ?? account.routes.find((route) => route.kind === "plan")?.id ?? "plan";
  const agent = providerClients.get(account.driver)?.label ?? String(account.driver);
  return (
    <View className="gap-3 rounded-[24px] bg-grouped-card p-4">
      {account.routes.filter(isReportedExtraRoute).map((route) => {
        const used = route.windows[0]?.meter === "amount" ? route.windows[0].usedPercent : null;
        return (
          <View key={route.id} className="gap-1.5">
            <Text className="text-sm font-t3-medium text-foreground">{route.label}</Text>
            <Text className="text-sm text-foreground-muted">
              {routeStateText(route, route.id === paying, gt)}
            </Text>
            {used !== null && typeof route.windows[0]?.remainingAmount === "number" ? (
              <View className="h-1.5 overflow-hidden rounded-full bg-subtle-strong">
                <View
                  style={{ width: `${Math.max(0, 100 - used)}%`, backgroundColor: color }}
                  className="h-full rounded-full"
                />
              </View>
            ) : null}
          </View>
        );
      })}
      <Pressable
        accessibilityRole="button"
        onPress={() => navigation.navigate("SettingsAgentDetail", { agentKey: account.driver })}
        className="min-h-11 flex-row items-center justify-between"
      >
        <Text className="text-sm font-t3-medium text-primary">
          {gt`Change how ${{ agent }} pays`}
        </Text>
        <SymbolView name="chevron.right" size={14} tintColorClassName="accent-icon" />
      </Pressable>
    </View>
  );
}
