import {
  EnvironmentId,
  ProviderDriverKind,
  ProviderInstanceId,
  type ServerProvider,
} from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  agentStatus,
  agentStatusText,
  agentStatusTextAfterShare,
  fleetAgents,
  splitAgents,
  type AgentHostTarget,
} from "./agents.ts";

const target = (name: string, providerInstances: Record<string, unknown> = {}) =>
  ({
    environmentId: EnvironmentId.make(name),
    label: name,
    serverConfig: { managedPolicy: undefined, settings: { providerInstances } },
  }) as unknown as AgentHostTarget;

const provider = (
  driver: string,
  fields: Omit<Partial<ServerProvider>, "instanceId"> & { readonly instanceId?: string } = {},
) =>
  ({
    driver: ProviderDriverKind.make(driver),
    enabled: true,
    installed: true,
    auth: { status: "authenticated" },
    ...fields,
    instanceId: ProviderInstanceId.make(fields.instanceId ?? driver),
  }) as ServerProvider;

const HOSTS = ["apex", "p1", "mack", "Macked"].map((name) =>
  target(
    name,
    name === "mack" ? { vibe: { driver: "acpRegistry", config: { agentId: "mistral-vibe" } } } : {},
  ),
);

function agentsOf(providers: (host: string) => ServerProvider[]) {
  return fleetAgents(
    HOSTS,
    new Map(HOSTS.map((host) => [host.environmentId as string, providers(host.label)])),
  );
}

describe("fleet agents", () => {
  it("lists each agent once, with one cell per host", () => {
    const agents = agentsOf(() => [provider("codex"), provider("claudeAgent")]);
    expect(agents.map((agent) => [agent.label, agent.hosts.length])).toEqual([
      ["Claude", 4],
      ["Codex", 4],
    ]);
  });

  it("keeps a second Claude account inside Claude, and the registry's Mistral Vibe out", () => {
    const agents = agentsOf((host) => [
      provider("claudeAgent"),
      provider("claudeAgent", { instanceId: "claude-work" }),
      provider("mistral"),
      ...(host === "mack" ? [provider("acpRegistry", { instanceId: "vibe" })] : []),
    ]);
    expect(agents.map((agent) => agent.label)).toEqual(["Claude", "Mistral Vibe"]);
    const claude = agents[0]!;
    expect(claude.hosts[0]!.provider.instanceId).toBe("claudeAgent");
    expect(claude.hosts[0]!.extras.map((extra) => extra.instanceId)).toEqual(["claude-work"]);
  });

  it("says how far each agent is signed in, without counting hosts that lack it", () => {
    const status = (signedIn: (host: string) => boolean, installedOn?: (host: string) => boolean) =>
      agentStatus(
        agentsOf((host) => [
          provider("codex", {
            installed: installedOn?.(host) ?? true,
            auth: { status: signedIn(host) ? "authenticated" : "unauthenticated" },
          }),
        ])[0]!,
      );
    expect(status(() => true)).toEqual({ kind: "signed-in", hosts: 4 });
    expect(status((host) => host === "apex" || host === "Macked")).toEqual({
      kind: "partly-signed-in",
      signedIn: 2,
      hosts: 4,
    });
    expect(status(() => false)).toEqual({ kind: "signed-out" });
    expect(
      status(
        () => true,
        (host) => host === "apex" || host === "p1",
      ),
    ).toEqual({ kind: "signed-in", hosts: 2 });
  });

  it("tells an API key from a subscription, and an agent turned off from one not installed", () => {
    const keyed = agentsOf(() => [
      provider("mistral", { auth: { status: "authenticated", type: "api_key" } }),
    ])[0]!;
    expect(agentStatus(keyed)).toEqual({ kind: "api-key", hosts: 4 });
    const off = agentsOf(() => [provider("mistral", { enabled: false })])[0]!;
    expect(agentStatus(off)).toEqual({ kind: "off" });
    const missing = agentsOf(() => [provider("opencode", { installed: false })])[0]!;
    expect(agentStatus(missing)).toEqual({ kind: "not-installed" });
    expect(splitAgents([off, missing, keyed]).notSetUp.map((agent) => agent.label)).toEqual([
      "Mistral Vibe",
      "OpenCode",
    ]);
  });

  it("counts the fleet hosts this client does not follow from their records", () => {
    const codex = agentsOf((host) =>
      host === "apex" ? [provider("codex")] : [provider("codex", { installed: false })],
    )[0]!;
    const unfollowed = [
      { installed: true, enabled: true, auth: { status: "unauthenticated" } },
      { installed: true, enabled: true, auth: { status: "authenticated" } },
    ];
    expect(agentStatus(codex, unfollowed)).toEqual({
      kind: "partly-signed-in",
      signedIn: 2,
      hosts: 3,
    });
    const notHere = agentsOf(() => [provider("grokBuild", { installed: false })])[0]!;
    expect(splitAgents([notHere]).notSetUp).toHaveLength(1);
    expect(splitAgents([notHere], () => unfollowed).setUp).toHaveLength(1);
  });
});

describe("an agent row's status line", () => {
  it("counts only hosts the agent is installed on", () => {
    expect(agentStatusText({ kind: "signed-in", hosts: 4 }, 4)).toBe("Signed in on all 4 hosts");
    expect(agentStatusText({ kind: "partly-signed-in", signedIn: 2, hosts: 4 }, 4)).toBe(
      "Signed in on 2 of 4 hosts",
    );
    expect(agentStatusText({ kind: "signed-in", hosts: 2 }, 4)).toBe(
      "Signed in on both hosts it's installed on",
    );
    expect(agentStatusText({ kind: "signed-in", hosts: 3 }, 4)).toBe(
      "Signed in on all 3 hosts it's installed on",
    );
    expect(agentStatusText({ kind: "partly-signed-in", signedIn: 1, hosts: 2 }, 4)).toBe(
      "Signed in on 1 of 2 hosts it's installed on",
    );
    expect(agentStatusText({ kind: "signed-out" }, 4)).toBe("Not signed in on any host");
  });

  it("counts a settled share that left hosts behind, not the token those hosts still have", () => {
    const signedIn = { kind: "signed-in" as const, hosts: 4 };
    const settled = [
      { phase: "succeeded" },
      { phase: "succeeded" },
      { phase: "failed" },
      { phase: "failed" },
    ];
    expect(agentStatusTextAfterShare(signedIn, 4, settled)).toBe("Signed in on 2 of 4 hosts");
    expect(
      agentStatusTextAfterShare(signedIn, 4, [
        { phase: "succeeded" },
        { phase: "running" },
        { phase: "failed" },
      ]),
    ).toBe("Signed in on all 4 hosts");
    expect(
      agentStatusTextAfterShare(
        signedIn,
        4,
        [{ phase: "succeeded" }, { phase: "succeeded" }, { phase: "succeeded" }, { phase: "succeeded" }],
      ),
    ).toBe("Signed in on all 4 hosts");
  });
});
