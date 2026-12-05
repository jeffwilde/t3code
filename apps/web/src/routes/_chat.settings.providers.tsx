import { createFileRoute } from "@tanstack/react-router";
import { EnvironmentId, ProviderInstanceId } from "@t3tools/contracts";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { useGT } from "gt-react";

import { FleetAgentsSettings } from "../components/fleet/FleetAgentsSettings";
import { ProviderSettingsPanel } from "../components/settings/ProviderSettingsPanel";
import { fleetPrivateWeb } from "../fleetPrivate";
import { useSettingsScope } from "../components/settings/SettingsScopeContext";

const decodeEnvironmentId = Schema.decodeUnknownOption(EnvironmentId);
const decodeProviderInstanceId = Schema.decodeUnknownOption(ProviderInstanceId);

function SettingsProvidersRoute() {
  const target = Route.useSearch();
  // RoboCode lists agents, not providers per host. One host's full provider settings open only
  // from an agent's "More settings".
  if (fleetPrivateWeb && !(target.environmentId && target.instanceId)) {
    return (
      <FleetAgentsSettings
        agentKey={target.agent}
        startSignIn={target.signIn === true}
        section={target.section}
      />
    );
  }
  return <SettingsProvidersForEnvironment />;
}

function SettingsProvidersForEnvironment() {
  const target = Route.useSearch();
  const { environment, scope } = useSettingsScope();
  const gt = useGT();
  if (!environment) {
    return (
      <p className="p-8 text-sm text-muted-foreground">
        {fleetPrivateWeb
          ? scope.kind === "environment"
            ? gt`Reconnect ${{ host: scope.label }} to change its agent settings.`
            : gt`Connect a host to change its agent settings.`
          : scope.kind === "environment"
            ? gt`Reconnect ${{ label: scope.label }} to set up its providers.`
            : gt`Connect an environment to set up its providers.`}
      </p>
    );
  }
  return (
    <ProviderSettingsPanel
      environmentId={environment.environmentId}
      {...(target.instanceId ? { instanceId: target.instanceId } : {})}
      projectIds={
        scope.kind === "project" || scope.kind === "checkout"
          ? scope.members
              .filter((member) => member.environmentId === environment.environmentId)
              .map((member) => member.id)
          : []
      }
      scoped
    />
  );
}

export const Route = createFileRoute("/_chat/settings/providers")({
  validateSearch: (
    raw: Record<string, unknown>,
  ): {
    environmentId?: EnvironmentId;
    instanceId?: ProviderInstanceId | undefined;
    /** RoboCode: the agent whose screen is open. */
    agent?: string;
    /** RoboCode: opened from Needs attention's Sign in, so the agent's sign-in starts. */
    signIn?: boolean;
    /** RoboCode: the agent page section to open at, such as its Billing. */
    section?: "billing";
  } => {
    const environmentId = Option.getOrUndefined(decodeEnvironmentId(raw.environmentId));
    const agent =
      typeof raw.agent === "string" && raw.agent.length > 0 && raw.agent.length <= 256
        ? raw.agent
        : undefined;
    return {
      ...(environmentId ? { environmentId } : {}),
      ...(agent ? { agent } : {}),
      ...(agent && raw.signIn === true ? { signIn: true } : {}),
      ...(agent && raw.section === "billing" ? { section: "billing" as const } : {}),
      // An explicit undefined stops an invalid raw id from surviving the router's search merge.
      instanceId: Option.getOrUndefined(decodeProviderInstanceId(raw.instanceId)),
    };
  },
  component: SettingsProvidersRoute,
});
