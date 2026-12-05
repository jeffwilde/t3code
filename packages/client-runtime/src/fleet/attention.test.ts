import {
  EnvironmentId,
  ProviderDriverKind,
  ProviderInstanceId,
  type FleetHostProvider,
  type FleetHostRecord,
  type FleetMember,
  type RepairDescriptor,
} from "@t3tools/contracts";
import { FAKE_FLEET_HOST_RECORDS, FAKE_FLEET_MEMBERS } from "@t3tools/shared/fleetFixtures";
import { describe, expect, it } from "vite-plus/test";

import {
  fleetAttention,
  fleetAttentionCopy,
  hostSignIn,
  type FleetAttentionItem,
} from "./attention.ts";
import { fleetViewModel } from "./index.ts";

// The rc5 fleet from the design review's screenshots.
const HOSTS = ["apex", "p1", "mack", "Macked"] as const;
type Host = (typeof HOSTS)[number];
const members: FleetMember[] = HOSTS.map((name) => ({
  environmentId: EnvironmentId.make(name),
  name,
  origin: `https://${name}.fleet.invalid`,
}));

const repair = (
  kind: RepairDescriptor["kind"],
  driver: string,
  facts: Record<string, string> = {},
): RepairDescriptor => ({
  kind,
  subject: { driver: ProviderDriverKind.make(driver), instanceId: ProviderInstanceId.make(driver) },
  facts,
  actions: kind === "provider.auth" ? ["sign-in", "fix-with-agent"] : ["fix-with-agent", "retry"],
});

const agent = (
  driver: string,
  fields: Partial<FleetHostProvider> & { readonly repair?: RepairDescriptor[] } = {},
): FleetHostProvider => ({
  instanceId: ProviderInstanceId.make(driver),
  driver: ProviderDriverKind.make(driver),
  enabled: true,
  installed: true,
  auth: { status: "authenticated" },
  ...fields,
});

const NIX_FACTS = {
  installed: "0.172.0",
  latest: "0.174.0",
  manager: "nix-store",
  storePrefix: "/nix/store",
  readOnly: "true",
};

function providersOn(host: Host): FleetHostProvider[] {
  const codexSignedOut = host === "p1" || host === "mack";
  const claudeVersion = host === "mack" ? "2.1.335" : "2.1.332";
  return [
    agent("codex", {
      version: "0.172.0",
      auth: { status: codexSignedOut ? "unauthenticated" : "authenticated" },
      repair: [
        repair("provider.version", "codex", NIX_FACTS),
        ...(codexSignedOut
          ? [repair("provider.auth", "codex", { auth: "unauthenticated", method: "agent" })]
          : []),
      ],
    }),
    agent("claudeAgent", {
      version: claudeVersion,
      auth: { status: "unauthenticated" },
      repair: [
        repair("provider.auth", "claudeAgent", { auth: "unauthenticated" }),
        repair("provider.version", "claudeAgent", { installed: claudeVersion, latest: "2.1.336" }),
      ],
    }),
    ...(host === "p1" || host === "mack"
      ? [
          agent("opencode", {
            installed: false,
            repair: [repair("provider.missing", "opencode", { installed: "false" })],
          }),
        ]
      : [agent("opencode")]),
  ];
}

const template = FAKE_FLEET_HOST_RECORDS[0]!;
const records: FleetHostRecord[] = HOSTS.map((name) => ({
  ...template,
  environmentId: EnvironmentId.make(name),
  name,
  providers: providersOn(name),
}));
const items = fleetAttention(fleetViewModel(members, records));
const item = (driver: string, problem: FleetAttentionItem["problem"]) =>
  items.find((entry) => entry.driver === driver && entry.problem === problem)!;
const APEX = EnvironmentId.make("apex");
const copy = (entry: FleetAttentionItem, shares = true) =>
  fleetAttentionCopy(entry, { shares, locale: "en", coordinator: APEX });

describe("fleetAttention", () => {
  it("groups by agent and problem, never by host, and puts sign-ins first", () => {
    expect(items.map((entry) => entry.key)).toEqual([
      "claudeAgent:sign-in",
      "codex:sign-in",
      "opencode:missing",
      "codex:version",
      "claudeAgent:version",
    ]);
    expect(item("codex", "version").hosts.map((host) => host.name)).toEqual([
      "apex",
      "mack",
      "macked",
      "p1",
    ]);
    // A host reports a missing agent as `installed: "false"`, which is no version.
    expect(item("opencode", "missing").hosts.map((host) => host.version)).toEqual([
      undefined,
      undefined,
    ]);
    for (const entry of items) {
      for (const host of entry.hosts) {
        expect(host.descriptor.subject.environmentId).toBe(host.environmentId);
      }
    }
  });

  it("names the agent and lists the hosts in plain sentences", () => {
    expect(copy(item("claudeAgent", "sign-in"))).toEqual({
      title: "Claude is not signed in",
      detail: "On apex, mack, macked, and p1",
      action: "sign-in",
      actionLabel: "Sign in",
    });
    expect(copy(item("codex", "sign-in"))).toEqual({
      title: "Codex is not signed in on 2 hosts",
      detail: "mack and p1. Signed in on apex and macked.",
      action: "share-sign-in",
      actionLabel: "Share sign-in",
    });
    expect(copy(item("opencode", "missing"))).toEqual({
      title: "OpenCode is not installed on 2 hosts",
      detail: "mack and p1",
      action: "install",
      actionLabel: "Ask an agent to install",
    });
  });

  it("turns the Codex update on four hosts into one row with one button", () => {
    expect(copy(item("codex", "version"))).toEqual({
      title: "Codex update available",
      detail: "0.172.0 → 0.174.0 on all 4 hosts",
      action: "update",
      actionLabel: "Ask an agent to update",
    });
  });

  it("calls out the one host whose version differs", () => {
    expect(copy(item("claudeAgent", "version"))).toEqual({
      title: "Claude versions differ between hosts",
      detail: "mack has 2.1.335; the others have 2.1.332. Latest is 2.1.336.",
      action: "update",
      actionLabel: "Ask an agent to update",
    });
  });

  it("offers to share only a sign-in the coordinator holds", () => {
    const p1 = EnvironmentId.make("p1");
    const asked = fleetAttentionCopy(item("codex", "sign-in"), {
      shares: true,
      locale: "en",
      coordinator: p1,
    });
    expect([asked.action, asked.actionLabel]).toEqual(["sign-in", "Sign in"]);
  });

  it("names a registry agent by its own name and opens it by its key", () => {
    const registry = agent("acpRegistry", {
      instanceId: ProviderInstanceId.make("kiro-acp"),
      displayName: "Kiro",
      auth: { status: "unauthenticated" },
      repair: [repair("provider.auth", "acpRegistry", { auth: "unauthenticated" })],
    });
    const withRegistry = records.map((record) => ({
      ...record,
      providers: [...record.providers, registry],
    }));
    const found = fleetAttention(fleetViewModel(members, withRegistry)).find(
      (entry) => entry.driver === "acpRegistry",
    )!;
    expect(found.agent).toBe("Kiro");
    expect(found.agentKey).toBe("acpRegistry:kiro-acp");
  });

  it("signs in host by host when the agent cannot share its sign-in", () => {
    expect(copy(item("codex", "sign-in"), false)).toEqual({
      title: "Codex is not signed in on 2 hosts",
      detail: "Codex keeps its sign-in on each host.",
      action: "sign-in-on-host",
      actionLabel: "Sign in on mack",
    });
  });

  it("never shows contract keys, fact names or store paths", () => {
    for (const entry of items) {
      const text = Object.values(copy(entry)).join(" ");
      for (const raw of [
        "provider.",
        "storePrefix",
        "readOnly",
        "/nix/store",
        "auth:",
        "method:",
      ]) {
        expect(text).not.toContain(raw);
      }
    }
  });

  it("names the host when only one has the problem", () => {
    const single = fleetAttention(fleetViewModel(FAKE_FLEET_MEMBERS, FAKE_FLEET_HOST_RECORDS));
    const missing = single.find((entry) => entry.problem === "missing")!;
    expect(copy(missing)).toMatchObject({ title: "Claude is not installed on gamma", detail: "" });
  });
});

describe("one sign-in state for every screen", () => {
  it("lists every host the agent page calls not signed in, even one that raised no repair", () => {
    // rc10: apex and macked signed in; p1 signed out with a repair; mack's Vibe said "unknown"
    // and raised nothing, so Needs attention hid it while the agent page said "Needs sign-in".
    const vibe = (name: Host): FleetHostProvider =>
      name === "apex" || name === "Macked"
        ? agent("mistral")
        : name === "p1"
          ? agent("mistral", {
              auth: { status: "unauthenticated" },
              repair: [repair("provider.auth", "mistral", { auth: "unauthenticated" })],
            })
          : agent("mistral", { auth: { status: "unknown" } });
    const withVibe = records.map((record) => ({
      ...record,
      providers: [vibe(record.name as Host)],
    }));
    const view = fleetViewModel(members, withVibe);
    const listed = fleetAttention(view)
      .filter((entry) => entry.driver === "mistral" && entry.problem === "sign-in")
      .flatMap((entry) => entry.hosts.map((host) => host.name));
    const cells = view.agents.find((entry) => entry.key === "mistral")!.hosts;
    const providers = cells.map((cell) => cell.provider);
    const onAgentPage = cells
      .filter((cell) => hostSignIn(cell.provider!, providers) === "needs-sign-in")
      .map(
        (cell) =>
          view.hosts.find(({ member }) => member.environmentId === cell.environmentId)!.member.name,
      );
    expect(listed).toEqual(["mack", "p1"]);
    // Names as the hosts report them: "Macked" pinned at join time reads "macked".
    expect(view.hosts.map(({ member }) => member.name)).toEqual(["apex", "mack", "macked", "p1"]);
    expect(onAgentPage).toEqual(listed);
  });

  it("calls an unknown sign-in unknown for an agent no host signs in", () => {
    const unknown = agent("opencode", { auth: { status: "unknown" } });
    expect(hostSignIn(unknown, [unknown, unknown])).toBe("unknown");
    expect(hostSignIn(agent("opencode", { enabled: false }), [])).toBe("off");
  });
});

describe("update wording", () => {
  it("says both hosts for two and all N hosts for more", () => {
    const pi = (): FleetHostProvider =>
      agent("pi", {
        version: "0.9.0",
        repair: [repair("provider.version", "pi", { installed: "0.9.0", latest: "1.0.0" })],
      });
    const two = fleetViewModel(
      members.slice(0, 2),
      records.slice(0, 2).map((record) => ({ ...record, providers: [pi()] })),
    );
    const update = fleetAttention(two).find((entry) => entry.problem === "version")!;
    expect(fleetAttentionCopy(update, { shares: true, locale: "en" }).detail).toBe(
      "0.9.0 → 1.0.0 on both hosts",
    );
  });
});
