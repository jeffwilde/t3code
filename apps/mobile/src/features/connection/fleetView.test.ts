import { EnvironmentId } from "@t3tools/contracts";
import {
  FAKE_FLEET_ALPHA,
  FAKE_FLEET_HOST_RECORDS,
  FAKE_FLEET_MEMBERS,
} from "@t3tools/shared/fleetFixtures";
import { describe, expect, it } from "vite-plus/test";

import { fleetAgentCellState, fleetCoordinator, fleetRepairRows, fleetView } from "./fleetView";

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
    for (const agent of view.model.agents) {
      expect(agent.hosts).toHaveLength(FAKE_FLEET_MEMBERS.length);
    }
  });

  it("addresses each repair to the host that reported it", () => {
    const rows = fleetRepairRows(FAKE_FLEET_HOST_RECORDS);
    const reported = FAKE_FLEET_HOST_RECORDS.flatMap((record) =>
      record.providers.flatMap((provider) => provider.repair ?? []),
    );
    expect(rows.map((row) => row.descriptor)).toEqual(reported);
    expect(new Set(rows.map((row) => row.key)).size).toBe(rows.length);
    for (const row of rows) {
      const record = FAKE_FLEET_HOST_RECORDS.find((entry) =>
        entry.providers.some((provider) => provider.repair?.includes(row.descriptor)),
      )!;
      expect(row.environmentId).toBe(row.descriptor.subject.environmentId ?? record.environmentId);
    }
  });

  it("names each agent cell's state", () => {
    const provider = FAKE_FLEET_HOST_RECORDS[0]!.providers[0]!;
    expect(fleetAgentCellState(undefined)).toBe("absent");
    expect(fleetAgentCellState({ ...provider, installed: false })).toBe("missing");
    expect(fleetAgentCellState({ ...provider, installed: true, enabled: false })).toBe("off");
    expect(
      fleetAgentCellState({
        ...provider,
        installed: true,
        enabled: true,
        auth: { status: "authenticated" },
      }),
    ).toBe("signed-in");
    expect(
      fleetAgentCellState({
        ...provider,
        installed: true,
        enabled: true,
        auth: { status: "unknown" },
      }),
    ).toBe("signed-out");
  });
});
