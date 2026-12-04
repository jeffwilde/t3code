import {
  ProviderDriverKind,
  ProviderInstanceId,
  type FleetHostRecord,
  type ServerProvider,
} from "@t3tools/contracts";
import { FAKE_FLEET_HOST_RECORDS, FAKE_FLEET_MEMBERS } from "@t3tools/shared/fleetFixtures";
import { describe, expect, it } from "vite-plus/test";

import { fleetAttention } from "./attention.ts";
import { fleetViewModel } from "./index.ts";
import { liveFleetView } from "./liveFleet.ts";

const [alpha, beta] = FAKE_FLEET_MEMBERS.map((member) => member.environmentId) as [
  (typeof FAKE_FLEET_MEMBERS)[number]["environmentId"],
  (typeof FAKE_FLEET_MEMBERS)[number]["environmentId"],
];
const CODEX = ProviderInstanceId.make("codex");

const snapshot = (fields: Partial<ServerProvider> = {}) =>
  ({
    instanceId: CODEX,
    driver: ProviderDriverKind.make("codex"),
    enabled: true,
    installed: true,
    version: "0.172.0",
    auth: { status: "authenticated" },
    ...fields,
  }) as ServerProvider;

// Records published before a sign-in: Codex signed out with a sign-in repair on beta.
const signedOutRecords: FleetHostRecord[] = FAKE_FLEET_HOST_RECORDS.map((record) =>
  record.environmentId === beta
    ? {
        ...record,
        providers: record.providers.map((provider) =>
          provider.instanceId === CODEX
            ? {
                ...provider,
                auth: { status: "unauthenticated" },
                repair: [
                  {
                    kind: "provider.auth",
                    subject: { driver: provider.driver, instanceId: CODEX },
                    facts: {},
                    actions: ["sign-in"],
                  },
                ],
              }
            : provider,
        ),
      }
    : record,
);
const stale = fleetViewModel(FAKE_FLEET_MEMBERS, signedOutRecords);
const codexSignIns = (view: typeof stale) =>
  fleetAttention(view).filter((item) => item.key === "codex:sign-in");

describe("liveFleetView", () => {
  it("answers from the live snapshot where this client follows the host", () => {
    expect(codexSignIns(stale)).toHaveLength(1);
    const live = liveFleetView(stale, (environmentId) =>
      environmentId === alpha ? undefined : { providers: [snapshot()], providerInstances: {} },
    );
    expect(codexSignIns(live)).toEqual([]);
    const cell = live.agents
      .find((agent) => agent.key === "codex")!
      .hosts.find((host) => host.environmentId === beta)!;
    expect(cell.provider?.auth.status).toBe("authenticated");
  });

  it("keeps the record for a host this client is not connected to", () => {
    const live = liveFleetView(stale, (environmentId) =>
      environmentId === alpha ? { providers: [snapshot()], providerInstances: {} } : undefined,
    );
    const recorded = codexSignIns(stale).map((item) =>
      item.hosts.map((host) => host.environmentId),
    );
    expect(recorded[0]).toContain(beta);
    expect(codexSignIns(live).map((item) => item.hosts.map((host) => host.environmentId))).toEqual(
      recorded,
    );
  });

  it("leaves the registry's Mistral Vibe instance out", () => {
    const vibe = snapshot({
      instanceId: ProviderInstanceId.make("vibe"),
      driver: ProviderDriverKind.make("acpRegistry"),
    });
    const live = liveFleetView(stale, (environmentId) =>
      environmentId === alpha
        ? {
            providers: [snapshot(), vibe],
            providerInstances: {
              vibe: {
                driver: ProviderDriverKind.make("acpRegistry"),
                config: { agentId: "mistral-vibe" },
              },
            },
          }
        : undefined,
    );
    expect(live.agents.map((agent) => agent.key)).not.toContain("acpRegistry:vibe");
  });

  it("shows Mistral Vibe once when a host it does not follow still lists the registry's copy", () => {
    const mistral = (status: "authenticated" | "unauthenticated") => ({
      instanceId: ProviderInstanceId.make("mistral"),
      driver: ProviderDriverKind.make("mistral"),
      displayName: "Mistral Vibe",
      enabled: true,
      installed: true,
      auth: { status },
      ...(status === "unauthenticated"
        ? {
            repair: [
              {
                kind: "provider.auth" as const,
                subject: {
                  driver: ProviderDriverKind.make("mistral"),
                  instanceId: ProviderInstanceId.make("mistral"),
                },
                facts: {},
                actions: ["sign-in" as const],
              },
            ],
          }
        : {}),
    });
    const registryVibe = {
      instanceId: ProviderInstanceId.make("mistral-vibe"),
      driver: ProviderDriverKind.make("acpRegistry"),
      displayName: "Mistral Vibe",
      enabled: true,
      installed: true,
      auth: { status: "unauthenticated" as const },
      repair: [
        {
          kind: "provider.auth" as const,
          subject: {
            driver: ProviderDriverKind.make("acpRegistry"),
            instanceId: ProviderInstanceId.make("mistral-vibe"),
          },
          facts: {},
          actions: ["sign-in" as const],
        },
      ],
    };
    const records: FleetHostRecord[] = FAKE_FLEET_HOST_RECORDS.map((record) => ({
      ...record,
      providers:
        record.environmentId === alpha
          ? [mistral("authenticated")]
          : [mistral("unauthenticated"), registryVibe],
    }));
    const view = liveFleetView(fleetViewModel(FAKE_FLEET_MEMBERS, records), () => undefined);
    const titles = fleetAttention(view).map((item) => item.agent);
    expect(titles.filter((title) => title === "Mistral Vibe")).toHaveLength(1);
    expect(fleetAttention(view).map((item) => item.agentKey)).toEqual(["mistral"]);
  });
});
