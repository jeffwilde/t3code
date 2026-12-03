import { describe, expect, it } from "vite-plus/test";

import { attachedFleetHosts, joinKey } from "./fleetJoin.logic";

const TARGETS = JSON.stringify([
  { environmentId: "beta", origin: "https://beta.example.ts.net:8445" },
  { environmentId: "alpha", origin: "https://alpha.example.ts.net:8445" },
  { environmentId: "gamma", origin: "https://gamma.example.ts.net:8445" },
]);

describe("attached fleet hosts", () => {
  it("joins the connected fleet hosts at their fleet origins", () => {
    // "local" is this desktop's own loopback environment; it is not a fleet target.
    expect(attachedFleetHosts(TARGETS, ["local", "beta", "alpha"])).toEqual([
      { environmentId: "alpha", origin: "https://alpha.example.ts.net:8445" },
      { environmentId: "beta", origin: "https://beta.example.ts.net:8445" },
    ]);
  });

  it("joins nothing without a fleet target list", () => {
    expect(attachedFleetHosts(null, ["alpha"])).toEqual([]);
    expect(attachedFleetHosts("not json", ["alpha"])).toEqual([]);
  });

  it("names the same attached set the same way, whatever order it connected in", () => {
    expect(joinKey(attachedFleetHosts(TARGETS, ["beta", "alpha"]))).toBe(
      joinKey(attachedFleetHosts(TARGETS, ["alpha", "beta"])),
    );
    expect(joinKey(attachedFleetHosts(TARGETS, ["alpha"]))).not.toBe(
      joinKey(attachedFleetHosts(TARGETS, ["alpha", "gamma"])),
    );
  });
});
