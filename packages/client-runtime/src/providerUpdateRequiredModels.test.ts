import { ProviderDriverKind } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  formatProviderUpdateRequiredNotice,
  providerUpdateChannelLags,
  providerUpdateRequiredRepair,
} from "./providerUpdateRequiredModels.ts";

describe("formatProviderUpdateRequiredNotice", () => {
  it("does not ask for an update the install's own channel cannot deliver", () => {
    const homebrewClaude = {
      driver: ProviderDriverKind.make("claudeAgent"),
      updateRequiredModels: [
        { slug: "claude-fable-5-2", name: "Claude Fable 5.2", minVersion: "2.1.321" },
      ],
      versionAdvisory: {
        status: "current" as const,
        currentVersion: "2.1.311",
        latestVersion: "2.1.311",
        updateCommand: "brew upgrade --cask claude-code",
        canUpdate: true,
        checkedAt: null,
        message: null,
      },
    };

    const notice = formatProviderUpdateRequiredNotice(homebrewClaude);

    expect(notice).toBe(
      "Using Claude Fable 5.2 requires Claude Code v2.1.321 or newer, but the claude-code Homebrew cask only has v2.1.311. Switch to the claude-code@latest cask: brew uninstall --cask claude-code && brew install --cask claude-code@latest",
    );
    expect(providerUpdateChannelLags(homebrewClaude)).toBe(true);
    expect(
      formatProviderUpdateRequiredNotice({
        ...homebrewClaude,
        versionAdvisory: { ...homebrewClaude.versionAdvisory, updateCommand: null },
      }),
    ).toBe(
      "Using Claude Fable 5.2 requires Claude Code v2.1.321 or newer, but the newest this install can update to is v2.1.311. Install Claude Code another way or wait for a newer release.",
    );
    expect(
      formatProviderUpdateRequiredNotice({
        ...homebrewClaude,
        versionAdvisory: { ...homebrewClaude.versionAdvisory, latestVersion: "2.1.330" },
      }),
    ).toBe("Update Claude Code to v2.1.321 or newer to use Claude Fable 5.2.");
    expect(
      providerUpdateChannelLags({
        ...homebrewClaude,
        versionAdvisory: { ...homebrewClaude.versionAdvisory, latestVersion: "2.1.330" },
      }),
    ).toBe(false);
  });

  it("states only the facts in fleet builds and hands the fix to a repair", () => {
    const provider = {
      driver: ProviderDriverKind.make("claudeAgent"),
      updateRequiredModels: [
        { slug: "claude-fable-5-2", name: "Claude Fable 5.2", minVersion: "2.1.321" },
      ],
      versionAdvisory: {
        status: "current" as const,
        currentVersion: "2.1.311",
        latestVersion: "2.1.311",
        updateCommand: "brew upgrade --cask claude-code",
        canUpdate: true,
        checkedAt: null,
        message: null,
      },
    };
    const notice = formatProviderUpdateRequiredNotice(provider, "", undefined, "en", {
      fleet: true,
    });
    expect(notice).toBe(
      "Using Claude Fable 5.2 requires Claude Code v2.1.321 or newer on this host.",
    );
    expect(notice).not.toMatch(/brew|another way|npm|in a terminal/);

    expect(providerUpdateRequiredRepair(provider)).toEqual({
      kind: "provider.compat",
      subject: { driver: "claudeAgent" },
      facts: {
        required: "2.1.321",
        models: "claude-fable-5-2",
        installed: "2.1.311",
        "channel-latest": "2.1.311",
      },
      actions: ["fix-with-agent", "retry"],
    });
    const current = {
      ...provider,
      versionAdvisory: { ...provider.versionAdvisory, latestVersion: "2.1.330" },
    };
    expect(providerUpdateRequiredRepair(current)?.kind).toBe("provider.version");
    const hostRepair = {
      kind: "provider.version" as const,
      subject: {},
      facts: { manager: "nix-store" },
      actions: ["fix-with-agent" as const],
    };
    expect(
      providerUpdateRequiredRepair({
        ...provider,
        versionAdvisory: { ...provider.versionAdvisory, repair: hostRepair },
      }),
    ).toBe(hostRepair);
    expect(providerUpdateRequiredRepair({ ...provider, updateRequiredModels: [] })).toBeNull();
  });
});
