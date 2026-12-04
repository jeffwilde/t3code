/**
 * A provider as this host's fleet record shows it: status only, from structured fields the host
 * already holds. No secret, no free text, no email address leaves the host this way (HANDOFF 4.2, J8).
 */
import type { FleetHostProvider, RepairDescriptor, ServerProvider } from "@t3tools/contracts";

const EMAIL = /[^\s@]+@[^\s@]+/;
const MAX_LABEL = 64;

/** An account label as the fleet may see it: never an address, always bounded. */
export function publishableAccountLabel(label: string | undefined): string | undefined {
  const trimmed = label?.trim();
  if (trimmed === undefined || trimmed.length === 0 || EMAIL.test(trimmed)) return undefined;
  return trimmed.slice(0, MAX_LABEL);
}

export function projectProvider(
  provider: ServerProvider,
  declaredVersions: ReadonlyMap<string, string>,
): FleetHostProvider {
  const version = provider.installedVersion ?? provider.version ?? undefined;
  const wantedVersion = declaredVersions.get(provider.driver);
  const upstreamLatest = provider.versionAdvisory?.latestVersion ?? undefined;
  const account = publishableAccountLabel(provider.auth.label);
  const routes = provider.usageLimits?.routes?.map((route) => ({
    id: route.id,
    setupState: route.setup.state,
  }));
  const repair = [provider.versionAdvisory?.repair, provider.auth.repair].filter(
    (descriptor): descriptor is RepairDescriptor => descriptor !== undefined,
  );
  const displayName = provider.displayName?.trim().slice(0, MAX_LABEL);
  return {
    instanceId: provider.instanceId,
    driver: provider.driver,
    ...(displayName ? { displayName } : {}),
    enabled: provider.enabled,
    installed: provider.installed,
    ...(version === undefined ? {} : { version }),
    ...(wantedVersion === undefined ? {} : { wantedVersion }),
    ...(upstreamLatest === undefined ? {} : { upstreamLatest }),
    auth: {
      status: provider.auth.status,
      ...(account === undefined ? {} : { account }),
    },
    ...(routes === undefined || routes.length === 0 ? {} : { routes }),
    ...(repair.length === 0 ? {} : { repair }),
  };
}
