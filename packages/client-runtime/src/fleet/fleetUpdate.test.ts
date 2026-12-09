import { EnvironmentId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  FLEET_UPDATE_NO_CHECKOUT,
  fleetUpdateCandidateOrder,
  pickFleetUpdateHost,
  type FleetUpdatePrepareAnswer,
} from "./fleetUpdate.ts";

const id = (name: string) => EnvironmentId.make(name);

describe("pickFleetUpdateHost", () => {
  it("uses the session host when that host has the checkout", async () => {
    const calls: string[] = [];
    const choice = await pickFleetUpdateHost(id("session"), [
      { environmentId: id("session"), os: "darwin" },
      { environmentId: id("linux-a"), os: "linux" },
    ], async (environmentId) => {
      calls.push(environmentId);
      return environmentId === id("session") ? "config-repository" : "scratch";
    });
    expect(choice).toEqual({ kind: "host", environmentId: id("session") });
    expect(calls).toEqual([id("session")]);
  });

  it("uses another host when the session host is a scratch project, and tries Linux first", async () => {
    const calls: string[] = [];
    const hosts = [
      { environmentId: id("laptop"), os: "darwin" },
      { environmentId: id("linux-a"), os: "linux" },
      { environmentId: id("linux-b"), os: "linux" },
      { environmentId: id("session"), os: "darwin" },
    ];
    const answers = new Map<string, FleetUpdatePrepareAnswer>([
      [id("session"), "scratch"],
      [id("laptop"), "config-repository"],
      [id("linux-a"), "scratch"],
      [id("linux-b"), "config-repository"],
    ]);
    const choice = await pickFleetUpdateHost(id("session"), hosts, async (environmentId) => {
      calls.push(environmentId);
      return answers.get(environmentId) ?? "scratch";
    });
    expect(choice).toEqual({ kind: "host", environmentId: id("linux-b") });
    expect(calls).toEqual([id("session"), id("linux-a"), id("linux-b")]);
    expect(fleetUpdateCandidateOrder(id("session"), hosts)).toEqual([
      id("session"),
      id("linux-a"),
      id("linux-b"),
      id("laptop"),
    ]);
  });

  it("says no host has the checkout, and the message names no host", async () => {
    const hosts = [
      { environmentId: id("session"), os: "darwin" },
      { environmentId: id("linux-a"), os: "linux" },
    ];
    const choice = await pickFleetUpdateHost(id("session"), hosts, async () => "scratch");
    expect(choice).toEqual({ kind: "none", message: FLEET_UPDATE_NO_CHECKOUT });
    if (choice.kind !== "none") return;
    for (const host of hosts) {
      expect(choice.message).not.toContain(host.environmentId);
    }
    expect(choice.message).toBe(
      "No host has the nixfig checkout, so agents can't be updated from here.",
    );
  });
});
