/**
 * Whether this installation lets the app write a settings change at all: the same vetting the
 * settings service applies on write, run first as a dry run, so a refused change becomes one
 * change request for the installation's agent instead of a failed write on every host (HANDOFF 3.3).
 */
import type {
  ProviderInstanceMutation,
  ServerSettings,
  ServerSettingsPatch,
} from "@t3tools/contracts";
import { applyServerSettingsPatch } from "@t3tools/shared/serverSettings";

import type * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import { applyProviderInstanceMutation } from "../serverSettings.ts";

export type SettingsVetting =
  | { readonly _tag: "Allowed" }
  | { readonly _tag: "Refused"; readonly path: string };

export function vetSettingsChange(input: {
  readonly policy: Pick<ManagedPolicy.ManagedPolicy["Service"], "settings" | "providers">;
  readonly current: ServerSettings;
  readonly patch: ServerSettingsPatch;
  readonly providerInstanceMutation?: ProviderInstanceMutation | undefined;
}): SettingsVetting {
  const patched = applyServerSettingsPatch(input.current, input.patch);
  const next =
    input.providerInstanceMutation === undefined
      ? patched
      : applyProviderInstanceMutation(patched, input.providerInstanceMutation);
  const vetted = input.policy.settings.vetWrite(input.current, next, input.patch);
  if (vetted._tag === "Locked") return { _tag: "Refused", path: vetted.path };
  const providers = input.policy.providers.vetWrite(input.current, vetted.settings);
  if (providers._tag === "Locked") return { _tag: "Refused", path: providers.path };
  if (providers._tag === "Disallowed") {
    return { _tag: "Refused", path: `providerInstances.${providers.instanceId}` };
  }
  return { _tag: "Allowed" };
}
