import { describe, expect, it } from "@effect/vitest";

import { ProviderDriverKind } from "@t3tools/contracts";

import type { ProviderMaintenanceCapabilities } from "@t3tools/provider-core/server/maintenance";
import {
  makeManualOnlyProviderMaintenanceCapabilities,
  makeProviderMaintenanceCapabilities,
} from "@t3tools/provider-core/server/maintenanceResolver";

import { describeProviderEvidence } from "./providerEvidence.ts";

const updatable = (updateExecutable: string, updateLockKey: string) =>
  makeProviderMaintenanceCapabilities({
    provider: ProviderDriverKind.make("claudeAgent"),
    packageName: "@anthropic-ai/claude-code",
    updateExecutable,
    updateArgs: [],
    updateLockKey,
    platform: "linux",
  });

const manual = (installPath: string, manualCommand?: string) =>
  makeManualOnlyProviderMaintenanceCapabilities({
    provider: ProviderDriverKind.make("claudeAgent"),
    packageName: "@anthropic-ai/claude-code",
    installPath,
    ...(manualCommand ? { manualCommand } : {}),
  });

const managerOf = (capabilities: ProviderMaintenanceCapabilities) =>
  describeProviderEvidence({ capabilities }).manager;

describe("describeProviderEvidence", () => {
  it("records a store install as read-only with its store prefix", () => {
    expect(
      describeProviderEvidence({ capabilities: manual("/nix/store/abc-claude-code/bin/claude") }),
    ).toEqual({
      manager: "nix-store",
      executableRealPath: "/nix/store/abc-claude-code/bin/claude",
      packageName: "@anthropic-ai/claude-code",
      storePrefix: "/nix/store",
      readOnly: true,
    });
  });

  it("names the manager the resolver proved, or the one the path belongs to", () => {
    expect(managerOf(updatable("npm", "npm-global:/usr/local"))).toBe("npm");
    expect(managerOf(updatable("/opt/homebrew/bin/brew", "homebrew"))).toBe("homebrew");
    expect(managerOf(updatable("pnpm", "pnpm-global"))).toBe("pnpm");
    expect(managerOf(updatable("/home/a/.local/bin/claude", "claudeAgent-native"))).toBe("native");
    expect(managerOf(manual("/opt/homebrew/Cellar/claude-code/2.1.0/bin/claude"))).toBe("homebrew");
    expect(managerOf(manual("/usr/lib/node_modules/@anthropic-ai/claude-code/cli.js"))).toBe("npm");
    expect(managerOf(manual("/opt/local/bin/claude", "sudo port upgrade claude-code"))).toBe(
      "macports",
    );
    expect(managerOf(manual("/opt/tools/claude"))).toBe("unknown");
  });
});
