import { fleetUpdateRow, fleetUpdateText, fleetViewModel } from "@t3tools/client-runtime/fleet";
import {
  EnvironmentId,
  ProviderDriverKind,
  ProviderInstanceId,
  type FleetHostRecord,
  type FleetMember,
} from "@t3tools/contracts";
import { describe, expect, it, vi } from "vite-plus/test";

vi.mock("expo-secure-store", () => ({
  getItemAsync: async () => null,
  setItemAsync: async () => {},
  deleteItemAsync: async () => {},
}));

import {
  FLEET_UPDATE_DEADLINE_MS,
  fleetUpdateBrief,
  fleetUpdatePhase,
  fleetUpdateSessionHost,
  type FleetUpdateRun,
} from "./fleetUpdate";

const NAMES = ["p1", "mack", "apex", "macked"] as const;
const members: FleetMember[] = NAMES.map((name) => ({
  environmentId: EnvironmentId.make(name),
  name,
  origin: `https://${name}.fleet.invalid`,
}));
const view = (codexOn: (host: string) => string) =>
  fleetViewModel(
    members,
    NAMES.map((name) => ({
      environmentId: EnvironmentId.make(name),
      name,
      providers: [
        {
          instanceId: ProviderInstanceId.make("codex"),
          driver: ProviderDriverKind.make("codex"),
          enabled: true,
          installed: true,
          version: codexOn(name),
          upstreamLatest: "0.174.0",
          auth: { status: "authenticated" },
        },
      ],
    })) as unknown as FleetHostRecord[],
  );

const run = (startedAt: number, only?: string): FleetUpdateRun => ({
  startedAt,
  targets: [{ agentKey: "codex", agent: "Codex", version: "0.174.0" }],
  hosts: NAMES.map((name) => EnvironmentId.make(name)),
  ...(only === undefined ? {} : { only: EnvironmentId.make(only) }),
  sessionHost: EnvironmentId.make("apex"),
});

describe("the fleet update row", () => {
  it("rests with the new versions and one button's worth of text", () => {
    const model = view(() => "0.172.0");
    expect(fleetUpdateText(fleetUpdateRow(model)!)).toEqual({
      title: "Agent updates available",
      subtitle: "Codex 0.172.0 → 0.174.0",
    });
    expect(fleetUpdatePhase(model, null, 0)).toEqual({ kind: "rest" });
  });

  it("runs on apex, and counts hosts as they arrive", () => {
    const model = view((host) => (host === "apex" || host === "p1" ? "0.174.0" : "0.172.0"));
    expect(fleetUpdateSessionHost(model, EnvironmentId.make("p1"))).toBe("apex");
    expect(fleetUpdatePhase(model, run(1_000), 2_000)).toEqual({
      kind: "running",
      done: 2,
      total: 4,
      next: "mack",
    });
  });

  it("is done once every host runs the new versions", () => {
    expect(
      fleetUpdatePhase(
        view(() => "0.174.0"),
        run(1_000),
        2_000,
      ),
    ).toEqual({ kind: "done" });
  });

  it("names the host that did not arrive in time, and retries only there", () => {
    const model = view((host) => (host === "mack" ? "0.172.0" : "0.174.0"));
    const phase = fleetUpdatePhase(model, run(0), FLEET_UPDATE_DEADLINE_MS + 1);
    expect(phase).toEqual({ kind: "failed", hosts: [{ id: "mack", name: "mack" }] });
    expect(fleetUpdatePhase(model, run(0, "mack"), 10)).toMatchObject({ kind: "running" });
  });

  it("briefs the session with the nixfig rules", () => {
    const brief = fleetUpdateBrief({
      targets: [{ agentKey: "codex", agent: "Codex", version: "0.174.0" }],
      hosts: ["apex", "mack", "macked", "p1"],
    });
    expect(brief).toContain("- Codex: 0.174.0");
    expect(brief).toContain("every fleet host (apex, mack, macked, p1)");
    expect(brief).toContain("clean snapshot of main");
    expect(brief).toContain("jeffwilde/ prefix");
    expect(brief).toContain("no Co-Authored-By lines");
    expect(brief).toContain("Merge to main");
    expect(brief).toContain("deploy daemon");
  });
});
