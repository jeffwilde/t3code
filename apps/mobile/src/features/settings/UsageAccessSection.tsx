import { useAtomValue } from "@effect/atom-react";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import { resolveProviderInstanceDisplayName } from "@t3tools/client-runtime/state/provider-instance-display";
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

import { ProviderIcon } from "../../components/ProviderIcon";
import { ErrorBanner } from "../../components/ui/ErrorBanner";
import { ListRowLayout } from "../../components/ui/ListRowLayout";
import { ThemedSwitch } from "../../components/ui/ThemedSwitch";
import { m } from "../../i18n/messages";
import { appAtomRegistry } from "../../state/atom-registry";
import { environmentPresentations } from "../../state/presentation";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentsWithScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { isFleetBuild } from "../connection/fleetBuild";
import { usageProviderKind } from "../usage/usageProviders";
import { SettingsSection } from "./components/SettingsSection";
import { useSettingsEnvironmentFilter } from "./settings-environment-filter";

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

/** One usage switch per agent, saved to every host that has it. */
export function UsageAccessSection() {
  const gt = useGT();
  const { availableTargets } = useSettingsEnvironmentFilter();
  const permitted = useEnvironmentsWithScope(availableTargets, AuthProvidersManageScope);
  const providersByEnvironment = useAtomValue(environmentPresentations.providersByEnvironmentAtom);
  const save = useSaveUsageAccess();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const agents = new Map<
    ProviderInstanceId,
    {
      label: string;
      driver: ProviderDriverKind;
      iconUrl: string | undefined;
      hosts: UsageAccessTarget[];
      on: boolean;
    }
  >();
  for (const environment of availableTargets) {
    if (!permitted.has(environment.environmentId)) continue;
    for (const provider of providersByEnvironment.get(environment.environmentId) ?? []) {
      if (!provider.enabled || usageProviderKind(provider.driver) === null) continue;
      const on = isUsageAccessOn(
        environment.serverConfig.settings.providerInstances[provider.instanceId]?.usageAccess,
        isFleetBuild(),
      );
      const target = {
        environmentId: environment.environmentId,
        instanceId: provider.instanceId,
        driver: provider.driver,
      };
      const agent = agents.get(provider.instanceId);
      if (agent) {
        agent.hosts.push(target);
        agent.on = agent.on && on;
      } else {
        agents.set(provider.instanceId, {
          label: resolveProviderInstanceDisplayName(provider),
          driver: provider.driver,
          iconUrl: provider.iconUrl,
          hosts: [target],
          on,
        });
      }
    }
  }
  if (agents.size === 0) return null;

  const toggle = async (hosts: readonly UsageAccessTarget[], on: boolean) => {
    setSaving(true);
    setError(null);
    setError(await save(hosts, on ? "allowed" : "denied"));
    setSaving(false);
  };

  return (
    <>
      <SettingsSection title={gt({ context: "settings section title" })`Usage`}>
        {[...agents].map(([instanceId, agent]) => (
          <ListRowLayout
            key={instanceId}
            leading={<ProviderIcon provider={agent.driver} iconUrl={agent.iconUrl} size={20} />}
            label={agent.label}
            description={gt`T3 Code reads this agent's session history on your hosts to chart tokens and cost.`}
            disabled={saving}
            accessory={
              <ThemedSwitch
                accessibilityLabel={gt`Show usage for ${{ agent: agent.label }}`}
                disabled={saving}
                style={{ alignSelf: "center" }}
                value={agent.on}
                onValueChange={(value) => void toggle(agent.hosts, value)}
              />
            }
          />
        ))}
      </SettingsSection>
      {error ? <ErrorBanner message={error} /> : null}
    </>
  );
}
