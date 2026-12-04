import {
  isRegistryMistralVibeConfig,
  PROVIDER_DISPLAY_NAMES,
  type EnvironmentId,
  type FleetHostProvider,
  type FleetHostRecord,
  type ProviderInstanceConfig,
  type RepairDescriptor,
  type ServerProvider,
} from "@t3tools/contracts";

import { fleetViewModel, type FleetViewModel } from "./index.ts";

/** What this client follows live of one host it is connected to. */
export interface LiveHost {
  readonly providers: ReadonlyArray<ServerProvider>;
  readonly providerInstances: Readonly<Record<string, ProviderInstanceConfig>>;
}

/**
 * Mistral is the dedicated driver; the registry's Mistral Vibe instance is not a second agent.
 * Only a host's own settings say which registry agent an instance runs.
 */
export function isRegistryMistralVibe(
  provider: Pick<ServerProvider, "driver" | "instanceId">,
  providerInstances: Readonly<Record<string, ProviderInstanceConfig>> | undefined,
): boolean {
  return (
    provider.driver === "acpRegistry" &&
    isRegistryMistralVibeConfig(providerInstances?.[provider.instanceId]?.config)
  );
}

/**
 * Where a host's settings are not at hand (its record, or an older host), a registry agent is told
 * apart by its name: one named like a dedicated driver the same host runs is that agent again.
 */
function duplicatesDedicatedDriver(
  provider: FleetHostProvider,
  providers: ReadonlyArray<FleetHostProvider>,
): boolean {
  if (provider.driver !== "acpRegistry" || !provider.displayName) return false;
  const name = provider.displayName.trim().toLowerCase();
  return providers.some(
    (other) =>
      other.driver !== "acpRegistry" &&
      PROVIDER_DISPLAY_NAMES[other.driver]?.toLowerCase() === name,
  );
}

/** A live snapshot as a host record shows it; what only the record knows is kept from it. */
function fromSnapshot(
  provider: ServerProvider,
  recorded: FleetHostProvider | undefined,
): FleetHostProvider {
  const version = provider.installedVersion ?? provider.version ?? undefined;
  const repair = [
    provider.versionAdvisory?.repair,
    provider.auth.repair,
    ...(provider.repair ?? []),
  ].filter((descriptor): descriptor is RepairDescriptor => descriptor !== undefined);
  const signedIn = provider.auth.status === "authenticated";
  return {
    instanceId: provider.instanceId,
    driver: provider.driver,
    ...(provider.displayName ? { displayName: provider.displayName } : {}),
    enabled: provider.enabled,
    installed: provider.installed,
    ...(version === undefined ? {} : { version }),
    ...(recorded?.wantedVersion === undefined ? {} : { wantedVersion: recorded.wantedVersion }),
    ...(provider.versionAdvisory?.latestVersion
      ? { upstreamLatest: provider.versionAdvisory.latestVersion }
      : {}),
    auth: {
      status: provider.auth.status,
      // How a sign-in is shared describes the held credential, so it holds only while signed in.
      ...(signedIn && recorded?.auth.scope ? { scope: recorded.auth.scope } : {}),
      ...(signedIn && recorded?.auth.keyFingerprint
        ? { keyFingerprint: recorded.auth.keyFingerprint }
        : {}),
    },
    ...(repair.length === 0 ? {} : { repair }),
  };
}

/**
 * The fleet with every connected host's agents taken from its live provider snapshots, the same
 * ones the agent screens draw. Host records fill in only for hosts this client is not connected
 * to, so one screen never shows two answers to "is it signed in".
 */
export function liveFleetView(
  view: FleetViewModel,
  live: (environmentId: EnvironmentId) => LiveHost | undefined,
): FleetViewModel {
  const records = view.hosts.flatMap(({ member, record }) => {
    const host = live(member.environmentId);
    if (host === undefined) {
      if (record === undefined) return [];
      const providers = record.providers.filter(
        (provider) => !duplicatesDedicatedDriver(provider, record.providers),
      );
      return [{ ...record, providers } satisfies FleetHostRecord];
    }
    const snapshots = host.providers
      .filter((provider) => !isRegistryMistralVibe(provider, host.providerInstances))
      .map((provider) =>
        fromSnapshot(
          provider,
          record?.providers.find((entry) => entry.instanceId === provider.instanceId),
        ),
      );
    if (record === undefined) return [];
    const providers = snapshots.filter(
      (provider) => !duplicatesDedicatedDriver(provider, snapshots),
    );
    return [{ ...record, providers } satisfies FleetHostRecord];
  });
  return fleetViewModel(
    view.hosts.map(({ member }) => member),
    records,
  );
}
