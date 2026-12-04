import { EnvironmentId } from "@t3tools/contracts";
import {
  FAKE_FLEET_ALPHA,
  FAKE_FLEET_HOST_RECORDS,
  FAKE_FLEET_MEMBERS,
} from "@t3tools/shared/fleetFixtures";
import { describe, expect, it } from "vite-plus/test";

import { fleetCoordinator, fleetView, hostsOnOtherVersions } from "./fleetView";

describe("fleet view", () => {
  it("asks the first connected host that reports a fleet build", () => {
    const plain = EnvironmentId.make("plain-host");
    expect(fleetCoordinator([plain, FAKE_FLEET_ALPHA], (id) => id === FAKE_FLEET_ALPHA)).toBe(
      FAKE_FLEET_ALPHA,
    );
    expect(fleetCoordinator([plain], () => false)).toBeNull();
  });

  it("lists every member, with an empty row for one that has not published a record", () => {
    const view = fleetView(FAKE_FLEET_MEMBERS, FAKE_FLEET_HOST_RECORDS);
    expect(view.model.hosts.map((host) => host.member.name)).toEqual(
      FAKE_FLEET_MEMBERS.map((member) => member.name),
    );
  });

  it("calls out the host on a different build than the others", () => {
    const record = (name: string, serverVersion: string) => ({
      environmentId: EnvironmentId.make(name),
      serverVersion,
    });
    const current = "0.1.14-nightly.20261203.5637+fleet.0f68ccd15e";
    expect([
      ...hostsOnOtherVersions([
        record("apex", current),
        record("p1", current),
        record("Macked", current),
        record("mack", "0.1.14-nightly.20261203.5637+fleet.ef3c7ea765"),
      ]),
    ]).toEqual(["mack"]);
    expect(hostsOnOtherVersions([record("a", "1"), record("b", "2")]).size).toBe(0);
    expect(hostsOnOtherVersions([record("a", "1"), record("b", "1")]).size).toBe(0);
  });
});
