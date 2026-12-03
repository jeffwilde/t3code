import {
  CredentialScope,
  FleetOperationHostPhase,
  FleetOperationHostReason,
  FleetOperationKind,
  FleetOperationPhase,
  ProviderBurnRouteSetupState,
  RepairAction,
  RepairKind,
  RUN_STOPPED_BY_PROVIDER_REASON,
  RUN_STOPPED_BY_USER_REASON,
} from "@t3tools/contracts";
import {
  burnRouteSetupLabel,
  credentialScopeLabel,
  fleetHostReasonLabel,
  fleetOperationKindLabel,
  fleetOperationPhaseLabel,
  repairActionLabel,
  repairKindLabel,
  runStopReasonLabel,
} from "./contractLabels.ts";
import { mFallback } from "gt-i18n";
import type { M } from "gt-i18n";
import { describe, expect, it } from "vite-plus/test";

describe("runStopReasonLabel", () => {
  const german = ((message, options) => `de: ${mFallback(message, options)}`) as M;

  it("translates the reasons the server writes when no one gave one", () => {
    expect(runStopReasonLabel(RUN_STOPPED_BY_USER_REASON, german)).toBe("de: Stopped by user");
    expect(runStopReasonLabel(RUN_STOPPED_BY_PROVIDER_REASON, german)).toBe(
      "de: Stopped by the provider",
    );
  });

  it("shows an agent's own reason as written", () => {
    expect(runStopReasonLabel("Stopped by an agent: tests pass", german)).toBe(
      "Stopped by an agent: tests pass",
    );
  });
});

describe("fleet labels", () => {
  it("label every value of the fleet enums, without sending anyone to a terminal", () => {
    const labels = [
      ...CredentialScope.literals.map((value) => credentialScopeLabel(value)),
      ...ProviderBurnRouteSetupState.literals.map((value) => burnRouteSetupLabel(value)),
      ...FleetOperationKind.literals.map((value) => fleetOperationKindLabel(value)),
      ...FleetOperationPhase.literals.map((value) => fleetOperationPhaseLabel(value)),
      ...FleetOperationHostPhase.literals.map((value) => fleetOperationPhaseLabel(value)),
      ...FleetOperationHostReason.literals.map((value) => fleetHostReasonLabel(value)),
      ...RepairKind.literals.map((value) => repairKindLabel(value)),
      ...RepairAction.literals.map((value) => repairActionLabel(value)),
    ];
    for (const label of labels) {
      expect(label.length).toBeGreaterThan(0);
      expect(label).not.toMatch(
        /npx|npm i|brew|auth login|systemctl|t3 service|t3 pair|in a terminal/,
      );
    }
    expect(fleetOperationPhaseLabel("needs-user")).toBe("Needs you");
    expect(credentialScopeLabel("per-host")).toBe("Signed in on each host");
  });
});
