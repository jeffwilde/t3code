import {
  fleetNeedsAttention,
  shareButtonLabel,
  signInCardState,
  signInCardText,
  type FleetSignInRow,
} from "@t3tools/client-runtime/fleet";
import { useNavigation } from "@react-navigation/native";
import { useGT, useLocale, useMessages } from "gt-react-native";

import { ProviderIcon } from "../../components/ProviderIcon";
import { AppText as Text } from "../../components/ui/AppText";
import { ControlPill } from "../../components/ui/ControlPill";
import { ListRowLayout } from "../../components/ui/ListRowLayout";
import type { useFleet } from "../connection/useFleetView";
import { useAgentSignIn } from "./agentSignIn";
import { SettingsSection } from "./components/SettingsSection";
import type { useFleetOperationStarter } from "./FleetOperations";
import { FleetUpdateRow } from "./FleetUpdateRow";
import { useFleetUpdateRun } from "./fleetUpdate";

type Fleet = ReturnType<typeof useFleet>;
type Operations = ReturnType<typeof useFleetOperationStarter>;

/**
 * Agents > Needs attention: the fleet update row first, then one sign-in row per agent, in the
 * fixed agent order. At most seven rows; absent when all is well.
 */
export function FleetAttentionSection({
  fleet,
  operations,
}: {
  readonly fleet: Fleet;
  readonly operations: Operations;
}) {
  const gt = useGT();
  const run = useFleetUpdateRun();
  const view = fleet.view?.model;
  if (view === undefined) return null;
  const section = fleetNeedsAttention(view);
  if (section.update === undefined && run === null && section.signIns.length === 0) return null;
  return (
    <SettingsSection title={gt`Needs attention`}>
      <FleetUpdateRow view={view} row={section.update} coordinator={fleet.coordinator} />
      {section.signIns.map((row) => (
        <SignInRow key={row.key} row={row} fleet={fleet} operations={operations} />
      ))}
    </SettingsSection>
  );
}

/**
 * One agent that misses a sign-in somewhere. "Share to mack" copies the existing sign-in to the
 * missing hosts right here; "Sign in" opens the agent's page with the sign-in started. A failure
 * is said on the agent's page only: here the row simply stays.
 */
function SignInRow({
  row,
  fleet,
  operations,
}: {
  readonly row: FleetSignInRow;
  readonly fleet: Fleet;
  readonly operations: Operations;
}) {
  const gt = useGT();
  const messages = useMessages();
  const locale = useLocale();
  const navigation = useNavigation();
  const signIn = useAgentSignIn({
    fleet,
    operations,
    agentKey: row.agentKey,
    instanceId: row.item.instanceId,
  });
  const missing = row.missing.map((host) => host.name);
  const state = signInCardState({ total: row.total, missing });
  const shares = state.kind === "some";
  const sharing = signIn.shareRunning;
  return (
    <ListRowLayout
      leading={<ProviderIcon provider={row.item.driver} size={20} />}
      label={row.agent}
      description={signInCardText(state, { locale }, messages)}
      accessory={
        sharing ? (
          <Text className="text-sm text-foreground-muted" numberOfLines={1}>
            {missing.length === 1
              ? gt`Sharing to ${{ host: missing[0]! }}…`
              : gt`Sharing to ${{ count: missing.length }} hosts…`}
          </Text>
        ) : (
          <ControlPill
            variant="pill"
            label={
              shares ? shareButtonLabel(missing, messages) : gt({ context: "button" })`Sign in`
            }
            onPress={() => {
              if (shares) void signIn.shareToMissing();
              else
                navigation.navigate("SettingsAgentDetail", {
                  agentKey: row.agentKey,
                  signIn: true,
                });
            }}
          />
        )
      }
    />
  );
}
