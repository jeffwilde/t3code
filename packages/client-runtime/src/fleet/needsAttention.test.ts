import {
  EnvironmentId,
  ProviderDriverKind,
  ProviderInstanceId,
  type FleetHostProvider,
  type FleetHostRecord,
  type FleetMember,
} from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { fleetViewModel } from "./index.ts";
import {
  fleetNeedsAttention,
  fleetUpdateRow,
  fleetUpdateText,
  hostsUpToDate,
  needsAttentionCount,
  shareButtonLabel,
  signInCardState,
  signInCardText,
  signInRowText,
} from "./needsAttention.ts";

// Members arrive in join order, not by name.
const NAMES = ["p1", "mack", "apex", "Macked"] as const;
const members: FleetMember[] = NAMES.map((name) => ({
  environmentId: EnvironmentId.make(name),
  name,
  origin: `https://${name}.fleet.invalid`,
}));

const agent = (driver: string, fields: Partial<FleetHostProvider> = {}): FleetHostProvider => ({
  instanceId: ProviderInstanceId.make(driver),
  driver: ProviderDriverKind.make(driver),
  enabled: true,
  installed: true,
  auth: { status: "authenticated" },
  ...fields,
});

const records = (
  providersOn: (host: string) => ReadonlyArray<FleetHostProvider>,
): FleetHostRecord[] =>
  NAMES.map((name) => ({
    environmentId: EnvironmentId.make(name),
    name: name.toLowerCase(),
    providers: [...providersOn(name.toLowerCase())],
  })) as unknown as FleetHostRecord[];

const view = (providersOn: (host: string) => ReadonlyArray<FleetHostProvider>) =>
  fleetViewModel(members, records(providersOn));

describe("one order, whatever the state", () => {
  it("lists hosts alphabetically and agents in the fixed order, before and after a sign-in", () => {
    const before = view((host) => [
      agent("pi"),
      agent("codex", { auth: { status: host === "mack" ? "unauthenticated" : "authenticated" } }),
      agent("claudeAgent"),
    ]);
    const after = view(() => [agent("pi"), agent("codex"), agent("claudeAgent")]);
    for (const model of [before, after]) {
      expect(model.hosts.map(({ member }) => member.name)).toEqual([
        "apex",
        "mack",
        "macked",
        "p1",
      ]);
      expect(model.agents.map((entry) => entry.key)).toEqual(["claudeAgent", "codex", "pi"]);
      for (const entry of model.agents)
        expect(entry.hosts.map((cell) => cell.environmentId)).toEqual([
          "apex",
          "mack",
          "Macked",
          "p1",
        ]);
    }
  });
});

describe("sign-in, 3 of 4 hosts", () => {
  const model = view((host) => [
    agent("codex", { auth: { status: host === "mack" ? "unauthenticated" : "authenticated" } }),
  ]);
  const section = fleetNeedsAttention(model);

  it("is one row that shares to mack only", () => {
    expect(section.signIns).toHaveLength(1);
    const row = section.signIns[0]!;
    expect(row.missing.map((host) => host.name)).toEqual(["mack"]);
    expect(row.total).toBe(4);
    const state = signInCardState({ total: row.total, missing: row.missing.map((h) => h.name) });
    expect(signInCardText(state, { locale: "en" })).toBe(
      "Signed in on 3 of 4 hosts. mack is missing.",
    );
    expect(shareButtonLabel(["mack"])).toBe("Share to mack");
  });

  it("counts two or more missing hosts", () => {
    expect(shareButtonLabel(["mack", "p1"])).toBe("Share to 2 hosts");
    expect(
      signInCardText(signInCardState({ total: 4, missing: ["p1", "mack"] }), { locale: "en" }),
    ).toBe("Signed in on 2 of 4 hosts. mack and p1 are missing.");
  });

  it("says when no host or every host is signed in", () => {
    expect(
      signInCardText(signInCardState({ total: 4, missing: ["a", "b", "c", "d"] }), {
        locale: "en",
      }),
    ).toBe("Not signed in. Sign in once and RoboCode shares it to all 4 hosts.");
    expect(signInCardText(signInCardState({ total: 4, missing: [] }), { locale: "en" })).toBe(
      "✓ Signed in on all 4 hosts.",
    );
  });
});

describe("hosts without the agent", () => {
  // OpenCode on apex and p1 only: mack and macked do not have it, so they miss nothing.
  const model = view((host) =>
    host === "apex" || host === "p1"
      ? [
          agent("opencode", {
            auth: { status: host === "p1" ? "unauthenticated" : "authenticated" },
          }),
        ]
      : [agent("opencode", { installed: false, auth: { status: "unauthenticated" } })],
  );

  it("are never missing a sign-in, and never offered a share", () => {
    const [row] = fleetNeedsAttention(model).signIns;
    expect(row!.missing.map((host) => host.name)).toEqual(["p1"]);
    expect(row!.total).toBe(2);
    expect(shareButtonLabel(row!.missing.map((host) => host.name))).toBe("Share to p1");
  });

  it("leave no row when every host that has the agent is signed in", () => {
    const signedIn = view((host) =>
      host === "apex" || host === "p1"
        ? [agent("opencode")]
        : [agent("opencode", { installed: false, auth: { status: "unauthenticated" } })],
    );
    expect(fleetNeedsAttention(signedIn).signIns).toEqual([]);
  });
});

describe("the Needs attention sign-in row", () => {
  it("says no host is signed in on one line, and keeps the share sentence for the card", () => {
    expect(
      signInRowText(signInCardState({ total: 4, missing: ["a", "b", "c", "d"] }), { locale: "en" }),
    ).toBe("Not signed in on any host");
    expect(signInRowText(signInCardState({ total: 4, missing: ["mack"] }), { locale: "en" })).toBe(
      "Signed in on 3 of 4 hosts. mack is missing.",
    );
  });
});

describe("the fleet update row", () => {
  const latest = (driver: string, version: string, upstreamLatest: string) =>
    agent(driver, { version, upstreamLatest });

  it("names each agent's new version, in agent order", () => {
    const model = view(() => [
      latest("pi", "1.7.0", "1.8.0"),
      latest("codex", "0.172.0", "0.174.0"),
      latest("claudeAgent", "2.1.332", "2.1.337"),
    ]);
    const row = fleetUpdateRow(model)!;
    expect(fleetUpdateText(row)).toEqual({
      title: "Agent updates available",
      subtitle: "Claude 2.1.332 → 2.1.337 · Codex 0.172.0 → 0.174.0 · Pi 1.7.0 → 1.8.0",
    });
    expect(needsAttentionCount(fleetNeedsAttention(model))).toBe(1);
  });

  it("says which host differs when nothing newer exists", () => {
    const model = view((host) => [
      agent("claudeAgent", { version: host === "mack" ? "2.1.335" : "2.1.332" }),
    ]);
    expect(fleetUpdateText(fleetUpdateRow(model)!)).toEqual({
      title: "Hosts don't match",
      subtitle: "mack runs Claude 2.1.335. The fleet runs 2.1.332.",
    });
  });

  it("is absent when every host runs the same newest agents", () => {
    expect(fleetUpdateRow(view(() => [agent("codex", { version: "0.174.0" })]))).toBeUndefined();
  });

  it("counts the hosts that reached the target versions", () => {
    const model = view((host) => [
      agent("codex", { version: host === "apex" || host === "p1" ? "0.174.0" : "0.172.0" }),
    ]);
    const done = hostsUpToDate(model, [{ agentKey: "codex", agent: "Codex", version: "0.174.0" }]);
    expect([...done].sort()).toEqual(["apex", "p1"]);
  });
});
