import {
  formatConjunctionList,
  shareLeftBehind,
  type FleetViewModel,
} from "@t3tools/client-runtime/fleet";
import {
  PROVIDER_DISPLAY_NAMES,
  type FleetMember,
  type FleetOperation,
  type ProviderDriverKind,
} from "@t3tools/contracts";
import { useGT, useLocale, useMessages } from "gt-react-native";

import { ProviderIcon } from "../../components/ProviderIcon";
import { ControlPill } from "../../components/ui/ControlPill";
import { ListRowLayout } from "../../components/ui/ListRowLayout";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { SettingsSection } from "./components/SettingsSection";
import type { useFleetOperationStarter } from "./FleetOperations";
import type { FleetShare } from "./fleetShares";

// What a host said when it kept a different key; the retry's replace approval covers it.
const KEPT_OLDER_KEY = /different credential than the approval replaces/i;

/**
 * Hosts a sign-in share did not reach, in one sentence with one button that shares it again
 * (and approves replacing their older keys). Nothing while the share runs or once it reached all.
 */
export function ShareLeftBehind({
  share,
  agent,
  driver,
  members,
  operations,
  standalone = false,
  onAgentPage = false,
}: {
  readonly share: FleetShare;
  readonly agent: string;
  readonly driver: ProviderDriverKind;
  readonly members: ReadonlyArray<FleetMember>;
  readonly operations: ReturnType<typeof useFleetOperationStarter>;
  /** Wraps the row in its own Needs attention section when the list has nothing else. */
  readonly standalone?: boolean;
  readonly onAgentPage?: boolean;
}) {
  const gt = useGT();
  const locale = useLocale();
  const messages = useMessages();
  const operation = useEnvironmentQuery(
    serverEnvironment.fleetOperationState({
      environmentId: share.via,
      input: { operationId: share.operationId },
    }),
  ).data as FleetOperation | null | undefined;
  const left = operation ? shareLeftBehind(operation) : null;
  if (left === null) return null;
  const hosts = formatConjunctionList(
    left.hosts.map(
      (environmentId) =>
        members.find((member) => member.environmentId === environmentId)?.name ?? environmentId,
    ),
    locale,
    messages,
  );
  const keptOlder = left.detail === undefined || KEPT_OLDER_KEY.test(left.detail);
  // On the agent's own page its name is the title already.
  const label = keptOlder
    ? onAgentPage
      ? gt`${{ hosts }} kept an older sign-in`
      : gt`${{ hosts }} kept an older ${{ agent }} sign-in`
    : onAgentPage
      ? gt`Not shared with ${{ hosts }}`
      : gt`${{ agent }} is not shared with ${{ hosts }}`;
  const row = (
    <ListRowLayout
      leading={<ProviderIcon provider={driver} size={20} />}
      label={label}
      description={keptOlder ? gt`Replace it with the one this phone shared.` : left.detail}
      accessory={
        // The tap is the approval, so a replacement says so.
        <ControlPill
          variant="pill"
          label={keptOlder ? gt`Replace` : gt`Share again`}
          onPress={() =>
            void operations.startOperation(
              left.retry,
              [share.via, ...left.hosts],
              left.hosts,
              share.via,
            )
          }
        />
      }
    />
  );
  return standalone ? <SettingsSection title={gt`Needs attention`}>{row}</SettingsSection> : row;
}

/** The agent a share was for, as the fleet names it; null when no host lists it any more. */
export function shareAgent(
  view: FleetViewModel,
  instanceId: string,
): { readonly agent: string; readonly driver: ProviderDriverKind } | null {
  for (const agent of view.agents) {
    const provider = agent.hosts.find((host) => host.provider?.instanceId === instanceId)?.provider;
    if (provider) {
      return {
        driver: provider.driver,
        // Named as Needs attention names it: a registry agent by itself, others by their driver.
        agent:
          (provider.driver === "acpRegistry" ? provider.displayName : undefined) ??
          PROVIDER_DISPLAY_NAMES[provider.driver] ??
          provider.displayName ??
          provider.driver,
      };
    }
  }
  return null;
}
