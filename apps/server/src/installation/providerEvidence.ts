import type { ProviderInstallEvidence, ProviderInstallManager } from "@t3tools/contracts";
import type { ProviderMaintenanceCapabilities } from "@t3tools/provider-core/server/maintenance";
import {
  homebrewOwnershipFromCommandPath,
  isNixStoreCommandPath,
  normalizeCommandPath,
  npmGlobalPrefixFromCommandPath,
} from "@t3tools/provider-core/server/maintenanceResolver";

const NIX_STORE_PREFIX = "/nix/store";

const UPDATER_MANAGERS: Readonly<Record<string, ProviderInstallManager>> = {
  "pnpm-global": "pnpm",
  "bun-global": "bun",
  "yarn-global": "yarn",
  "vite-plus-global": "vite-plus",
  homebrew: "homebrew",
  mise: "mise",
};

const managerOf = (capabilities: ProviderMaintenanceCapabilities): ProviderInstallManager => {
  const lockKey = capabilities.update?.lockKey;
  if (lockKey !== undefined) {
    if (lockKey.startsWith("npm-global:")) return "npm";
    if (lockKey.endsWith("-native")) return "native";
    return UPDATER_MANAGERS[lockKey] ?? "unknown";
  }
  if (capabilities.managedUpdate !== undefined) return "t3-managed";
  const manual = capabilities.manualCommand;
  if (manual?.startsWith("choco ")) return "chocolatey";
  if (manual?.startsWith("sudo port ")) return "macports";
  const installPath = capabilities.installPath;
  if (installPath === undefined) return "unknown";
  if (isNixStoreCommandPath(installPath)) return "nix-store";
  if (homebrewOwnershipFromCommandPath(installPath)) return "homebrew";
  if (/\/winget\//.test(normalizeCommandPath(installPath))) return "winget";
  if (
    capabilities.packageName &&
    npmGlobalPrefixFromCommandPath(installPath, capabilities.packageName)
  ) {
    return "npm";
  }
  return "unknown";
};

/**
 * Publishes the maintenance resolver's classification as facts beside the version advisory.
 * Installation skills, not product code, decide what an install route means for an update.
 */
export function describeProviderEvidence(input: {
  readonly capabilities: ProviderMaintenanceCapabilities;
}): ProviderInstallEvidence {
  const { capabilities } = input;
  const manager = managerOf(capabilities);
  const executable =
    capabilities.installPath ??
    (manager === "native" ? capabilities.update?.executable : undefined);
  return {
    manager,
    ...(executable ? { executableRealPath: executable } : {}),
    ...(capabilities.packageName ? { packageName: capabilities.packageName } : {}),
    ...(manager === "nix-store" ? { storePrefix: NIX_STORE_PREFIX, readOnly: true } : {}),
  };
}
