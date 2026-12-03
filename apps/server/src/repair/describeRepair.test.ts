import { assert, describe, it } from "@effect/vitest";
import {
  ProviderDriverKind,
  ProviderInstanceId,
  RepairDescriptor,
  type ServerProvider,
} from "@t3tools/contracts";
import {
  createProviderVersionAdvisory,
  makeManualOnlyProviderMaintenanceCapabilities,
} from "@t3tools/provider-core/server/maintenanceResolver";
import * as Schema from "effect/Schema";

import { applyProviderCompatibility } from "../provider/providerCompatibility.ts";
import { fleetMaintenanceDescribers, presentProviderForFleet } from "./describeRepair.ts";
import { REDACTED } from "./redact.ts";

const driver = ProviderDriverKind.make("claudeAgent");
const instanceId = ProviderInstanceId.make("claude-work");
const nixClaude = "/nix/store/0c2kbzqz3m0m4hcx2g7hq1n5wfs9a6xd-claude-code-1.0.92/bin/claude";
const decodeDescriptor = Schema.decodeUnknownSync(RepairDescriptor);

const nixAdvisory = (describers?: typeof fleetMaintenanceDescribers) =>
  createProviderVersionAdvisory({
    driver,
    currentVersion: "1.0.92",
    latestVersion: "1.0.100",
    checkedAt: "2026-12-03T00:00:00.000Z",
    maintenanceCapabilities: makeManualOnlyProviderMaintenanceCapabilities({
      provider: driver,
      packageName: "@anthropic-ai/claude-code",
      installPath: nixClaude,
    }),
    ...(describers ? { describers } : {}),
  });

const snapshot = (overrides: Partial<ServerProvider> = {}): ServerProvider => ({
  driver,
  instanceId,
  enabled: true,
  installed: true,
  version: "1.0.92",
  status: "ready",
  checkedAt: "2026-12-03T00:00:00.000Z",
  auth: { status: "authenticated" },
  models: [],
  skills: [],
  slashCommands: [],
  ...overrides,
});

describe("repair descriptors", () => {
  it("vendor builds keep the manual-update text for a Nix store install", () => {
    const advisory = nixAdvisory();
    assert.strictEqual(advisory.status, "behind_latest");
    assert.include(advisory.message ?? "", "update it with the app or tool that installed it");
    assert.isUndefined(advisory.repair);
  });

  it("a Nix store version mismatch produces a descriptor and no prose", () => {
    const advisory = nixAdvisory(fleetMaintenanceDescribers);
    assert.isNull(advisory.message);
    assert.isNull(advisory.updateCommand);
    assert.isFalse(advisory.canUpdate);
    const repair = decodeDescriptor(advisory.repair);
    assert.strictEqual(repair.kind, "provider.version");
    assert.deepStrictEqual(repair.facts, {
      installed: "1.0.92",
      latest: "1.0.100",
      manager: "nix-store",
      storePrefix: "/nix/store/0c2kbzqz3m0m4hcx2g7hq1n5wfs9a6xd-claude-code-1.0.92",
      executable: nixClaude,
      package: "@anthropic-ai/claude-code",
      readOnly: "true",
    });
    assert.deepStrictEqual(repair.actions, ["fix-with-agent", "retry"]);

    // The published snapshot names the instance and carries no instruction either.
    const published = applyProviderCompatibility(
      snapshot({ versionAdvisory: advisory }),
      undefined,
      undefined,
      true,
    );
    assert.strictEqual(published.versionAdvisory?.repair?.subject.instanceId, instanceId);
    assert.isNull(published.versionAdvisory?.message);
    assert.isNull(published.versionAdvisory?.updateCommand);
  });

  it("describes a behind advisory even when the resolver attached no descriptor", () => {
    const published = applyProviderCompatibility(
      snapshot({ versionAdvisory: nixAdvisory() }),
      undefined,
      undefined,
      true,
    );
    assert.strictEqual(published.versionAdvisory?.repair?.kind, "provider.version");
    assert.isNull(published.versionAdvisory?.message);
  });

  it("vendor builds publish snapshots unchanged", () => {
    const provider = snapshot({
      versionAdvisory: nixAdvisory(),
      auth: { status: "unauthenticated" },
    });
    assert.deepStrictEqual(
      applyProviderCompatibility(provider, undefined, undefined, false),
      provider,
    );
  });

  it("offers sign-in for an unauthenticated provider and clears it after sign-in", () => {
    const signedOut = presentProviderForFleet(snapshot({ auth: { status: "unauthenticated" } }));
    assert.strictEqual(signedOut.auth.repair?.kind, "provider.auth");
    assert.deepStrictEqual(signedOut.auth.repair?.actions, ["sign-in", "fix-with-agent"]);
    const signedIn = presentProviderForFleet({
      ...signedOut,
      auth: { ...signedOut.auth, status: "authenticated" },
    });
    assert.isUndefined(signedIn.auth.repair);
  });

  it("is idempotent, so republishing a presented snapshot changes nothing", () => {
    const once = presentProviderForFleet(
      snapshot({ versionAdvisory: nixAdvisory(), auth: { status: "unauthenticated" } }),
    );
    assert.deepStrictEqual(presentProviderForFleet(once), once);
  });

  it("never carries a token from provider output into descriptor facts", () => {
    const fakeToken = "sk-ant-oat01-FAKEfakeFAKEfake0123456789abcdefABCDEF";
    const advisory = nixAdvisory(fleetMaintenanceDescribers);
    const published = presentProviderForFleet(
      snapshot({
        versionAdvisory: {
          ...advisory,
          evidence: {
            manager: "unknown",
            executableRealPath: `/tmp/claude --api-key=${fakeToken}`,
          },
          repair: undefined,
        },
      }),
    );
    const serialized = JSON.stringify(published.versionAdvisory?.repair);
    assert.notInclude(serialized, fakeToken);
    assert.include(serialized, REDACTED);
  });
  it("replaces status text that sends the user out of the app", () => {
    const missing = presentProviderForFleet(
      snapshot({
        displayName: "Muse Code",
        installed: false,
        status: "error",
        message:
          "Muse Code CLI (`muse`) was not found. Install Muse Code and run `muse login` on this T3 server host.",
      }),
    );
    assert.strictEqual(missing.message, "Muse Code is not installed on this host.");
    const signedOut = presentProviderForFleet(
      snapshot({
        displayName: "Kiro",
        auth: { status: "unauthenticated" },
        message: "Kiro CLI is installed but not signed in. Run `kiro-cli login`.",
        subProviders: [
          {
            name: "Codex subscription",
            unavailableReason: "Signed out. Run `fx login codex` on this machine.",
          },
          { name: "Grok subscription" },
        ],
      }),
    );
    assert.strictEqual(signedOut.message, "Kiro is not signed in.");
    assert.deepStrictEqual(signedOut.subProviders, [
      { name: "Codex subscription", unavailableReason: "Codex subscription is not signed in." },
      { name: "Grok subscription" },
    ]);
    // In-app text stays.
    const disabled = snapshot({ message: "Pi is disabled in T3 Code settings." });
    assert.strictEqual(presentProviderForFleet(disabled).message, disabled.message);
    assert.deepStrictEqual(presentProviderForFleet(signedOut), signedOut);
  });
  it("describes a missing CLI and an incompatible version on the provider", () => {
    const missing = presentProviderForFleet(snapshot({ installed: false, status: "error" }));
    assert.deepStrictEqual(
      missing.repair?.map((repair) => repair.kind),
      ["provider.missing"],
    );
    const broken = presentProviderForFleet(
      snapshot({
        compatibilityAdvisory: {
          status: "broken",
          message: "This provider version is known to be incompatible with this T3 Code release.",
          recommendedVersion: "1.0.100",
          recommendedRange: null,
        },
      }),
    );
    assert.deepStrictEqual(broken.repair?.[0]?.facts, {
      installed: "1.0.92",
      compatibility: "broken",
      recommendedVersion: "1.0.100",
    });
    assert.deepStrictEqual(presentProviderForFleet(broken), broken);
    const { compatibilityAdvisory: _fixed, ...withoutAdvisory } = broken;
    const fixed = presentProviderForFleet(withoutAdvisory);
    assert.isUndefined(fixed.repair);
    assert.isUndefined(
      presentProviderForFleet(snapshot({ enabled: false, installed: false })).repair,
    );
  });
});
