import { describe, expect, it } from "vite-plus/test";

import { withFleetHostLabels } from "./fleetHostLabels";

describe("withFleetHostLabels", () => {
  it("lowercases only saved targets' labels and leaves profiles and credentials byte for byte", () => {
    const profile = { connectionId: "bearer:1ecbaeec", kind: "bearer", label: "Macked Profile" };
    const credential = { connectionId: "bearer:1ecbaeec", credential: { token: "Secret-Token" } };
    const saved = JSON.stringify({
      schemaVersion: 1,
      targets: [
        { _tag: "BearerConnectionTarget", connectionId: "bearer:1ecbaeec", label: "Macked" },
        { _tag: "BearerConnectionTarget", connectionId: "bearer:apex", label: "apex" },
      ],
      profiles: [profile],
      credentials: [credential],
      remoteDpopTokens: [],
    });
    const next = JSON.parse(withFleetHostLabels(saved));
    expect(next.targets.map((target: { label: string }) => target.label)).toEqual([
      "macked",
      "apex",
    ]);
    expect(next.profiles).toEqual([profile]);
    expect(next.credentials).toEqual([credential]);
  });

  it("leaves a document it cannot read, or one already lowercase, exactly as stored", () => {
    expect(withFleetHostLabels("{not json")).toBe("{not json");
    const lower = JSON.stringify({ targets: [{ label: "apex" }] });
    expect(withFleetHostLabels(lower)).toBe(lower);
  });
});
