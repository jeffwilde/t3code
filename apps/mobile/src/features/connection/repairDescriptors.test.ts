import type { RepairDescriptor } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { repairActionsFor, repairFacts } from "./repairDescriptors";

const descriptor: RepairDescriptor = {
  kind: "provider.auth",
  subject: {},
  facts: { installed: "1.0.92", manager: "nix-store" },
  actions: ["retry", "fix-with-agent", "sign-in", "update-client"],
};

describe("repair descriptors", () => {
  it("shows facts as name and value lines", () => {
    expect(repairFacts(descriptor)).toEqual(["installed: 1.0.92", "manager: nix-store"]);
  });

  it("orders actions and drops ones this device cannot take", () => {
    expect(repairActionsFor(descriptor, { canSignIn: true, canUpdateClient: true })).toEqual([
      "sign-in",
      "update-client",
      "fix-with-agent",
      "retry",
    ]);
    expect(repairActionsFor(descriptor, { canSignIn: false, canUpdateClient: false })).toEqual([
      "fix-with-agent",
      "retry",
    ]);
  });
});
