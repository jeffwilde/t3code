import type { ProviderAuthMethod } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { methodsCarryHints, phoneSignInMethods } from "./providerSignInMethods";

const method = (id: string, hints: Partial<ProviderAuthMethod> = {}): ProviderAuthMethod => ({
  id,
  name: id,
  description: null,
  type: "agent",
  ...hints,
});

describe("phone sign-in methods", () => {
  it("treats methods from an older host as carrying no hints", () => {
    expect(methodsCarryHints([method("browser"), method("api-key")])).toBe(false);
    expect(methodsCarryHints([method("browser", { remoteCapable: true })])).toBe(true);
  });

  it("drops methods whose UI half needs the host or a capability the phone lacks", () => {
    const ids = phoneSignInMethods([
      method("host-only", { remoteCapable: false }),
      method("terminal", { type: "terminal" }),
      method("loopback", { requires: ["loopbackCapture"] }),
      method("device-code", { remoteCapable: true }),
    ]).map((entry) => entry.id);
    expect(ids).toEqual(["loopback", "device-code"]);
  });

  it("offers the preferred method first, then shared credentials before per-host ones", () => {
    const ids = phoneSignInMethods([
      method("per-host", { credentialScope: "per-host" }),
      method("brokered", { credentialScope: "fleet-brokered" }),
      method("replicable", { credentialScope: "fleet-replicable" }),
      method("preferred", { preferred: true, credentialScope: "per-host" }),
      method("plain"),
    ]).map((entry) => entry.id);
    expect(ids).toEqual(["preferred", "replicable", "brokered", "per-host", "plain"]);
  });
});
