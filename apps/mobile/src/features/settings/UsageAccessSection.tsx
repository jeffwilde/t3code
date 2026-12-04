import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  AuthProvidersManageScope,
  isUsageAccessOn,
  withProviderUsageAccess,
  type EnvironmentId,
  type ProviderDriverKind,
  type ProviderInstanceId,
  type ProviderUsageAccess,
} from "@t3tools/contracts";
import { msg, useGT } from "gt-react-native";
import { useState } from "react";

import { ErrorBanner } from "../../components/ui/ErrorBanner";
import { ListRowLayout } from "../../components/ui/ListRowLayout";
import { ThemedSwitch } from "../../components/ui/ThemedSwitch";
import { brand } from "../../i18n/brandCopy";
import { m } from "../../i18n/messages";
import { appAtomRegistry } from "../../state/atom-registry";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentsWithScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { isFleetBuild } from "../connection/fleetBuild";
import { usageProviderKind } from "../usage/usageProviders";
import { SettingsSection } from "./components/SettingsSection";
import type { Agent } from "./agents";

export interface UsageAccessTarget {
  readonly environmentId: EnvironmentId;
  readonly instanceId: ProviderInstanceId;
  readonly driver: ProviderDriverKind;
}

/** Saves one usage answer for each listed agent on each listed host. Resolves to an error message, if any. */
export function useSaveUsageAccess() {
  const mutateProviderInstance = useAtomCommand(serverEnvironment.mutateProviderInstance, {
    reportFailure: false,
    reportDefect: false,
  });
  return async (
    targets: readonly UsageAccessTarget[],
    access: ProviderUsageAccess,
  ): Promise<string | null> => {
    // A save rewrites the instance from its saved settings, so a host waits until they have loaded.
    const saves = targets.flatMap((target) => {
      const config = appAtomRegistry.get(serverEnvironment.configValueAtom(target.environmentId));
      return config === null ? [] : [{ target, config }];
    });
    const results = await Promise.all(
      saves.map(({ target, config }) =>
        mutateProviderInstance({
          environmentId: target.environmentId,
          input: {
            patch: {},
            providerInstanceMutation: {
              operation: "upsert",
              instanceId: target.instanceId,
              instance: withProviderUsageAccess(
                config.settings.providerInstances[target.instanceId],
                target.driver,
                access,
              ),
            },
          },
        }),
      ),
    );
    const failure = results.find(
      (result) => result._tag === "Failure" && !isAtomCommandInterrupted(result),
    );
    if (failure === undefined || failure._tag !== "Failure") return null;
    const cause = squashAtomCommandFailure(failure);
    return cause instanceof Error
      ? (errorDisplayMessage(cause, m) ?? cause.message)
      : m(msg("Could not save usage access"));
  };
}

/** The agent's one usage switch, saved to every host that has it. Absent for agents with no usage. */
export function AgentUsageSection({ agent }: { readonly agent: Agent }) {
  const gt = useGT();
  const save = useSaveUsageAccess();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const permitted = useEnvironmentsWithScope(
    agent.hosts.map((host) => host.environment),
    AuthProvidersManageScope,
  );
  const hosts = agent.hosts.filter(
    (host) =>
      host.provider.enabled &&
      usageProviderKind(host.provider.driver) !== null &&
      permitted.has(host.environment.environmentId),
  );
  if (hosts.length === 0) return null;
  const on = hosts.every((host) =>
    isUsageAccessOn(
      host.environment.serverConfig.settings.providerInstances[host.provider.instanceId]
        ?.usageAccess,
      isFleetBuild(),
    ),
  );
  const toggle = async (value: boolean) => {
    setSaving(true);
    setError(null);
    setError(
      await save(
        hosts.map((host) => ({
          environmentId: host.environment.environmentId,
          instanceId: host.provider.instanceId,
          driver: host.provider.driver,
        })),
        value ? "allowed" : "denied",
      ),
    );
    setSaving(false);
  };
  return (
    <>
      <SettingsSection title={gt({ context: "settings section title" })`Usage`}>
        <ListRowLayout
          label={gt`Show usage for this agent`}
          description={gt`${{ product: brand("T3 Code") }} reads this agent's session history on your hosts to chart tokens and cost.`}
          disabled={saving}
          accessory={
            <ThemedSwitch
              accessibilityLabel={gt`Show usage for ${{ agent: agent.label }}`}
              disabled={saving}
              style={{ alignSelf: "center" }}
              value={on}
              onValueChange={(value) => void toggle(value)}
            />
          }
        />
      </SettingsSection>
      {error ? <ErrorBanner message={error} /> : null}
    </>
  );
}
