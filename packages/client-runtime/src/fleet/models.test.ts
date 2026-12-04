import {
  EnvironmentAuthorizationError,
  EnvironmentId,
  type FleetOperation,
  FleetError,
  ProviderInstanceId,
  ProviderSetupError,
  type ProviderBurnRoute,
  type ServerProviderUsageWindow,
} from "@t3tools/contracts";
import {
  FAKE_FLEET_HOST_RECORDS,
  FAKE_FLEET_MEMBERS,
  FAKE_FLEET_OPERATIONS,
} from "@t3tools/shared/fleetFixtures";
import { describe, expect, it } from "@effect/vitest";

import {
  burnRouteLines,
  fleetAgentStatus,
  fleetOperationRows,
  fleetSignInRequest,
  providerLabel,
  repairPrimaryAction,
  routePickerOptions,
  shareLeftBehind,
  toFleetError,
} from "./index.ts";

const INSTANCE = ProviderInstanceId.make("any");

const route = (id: string, fields: Partial<ProviderBurnRoute> = {}): ProviderBurnRoute => ({
  id,
  kind: "payg",
  label: id,
  windowIds: [],
  setup: { state: "ready" },
  credentialScope: "per-host",
  selectable: true,
  ...fields,
});
const usageWindow = (id: string, routeId?: string) =>
  ({
    id,
    label: id,
    usedPercent: 10,
    ...(routeId ? { routeId } : {}),
  }) as ServerProviderUsageWindow;

describe("fleet models", () => {
  it("shares a fleet-wide sign-in once and asks nothing of the fleet for a per-host one", () => {
    expect(fleetSignInRequest(INSTANCE, { id: "k", credentialScope: "fleet-replicable" })).toEqual({
      kind: "credential.propagate",
      instanceId: INSTANCE,
      methodId: "k",
      mode: "fleet-replicable",
      // The tap that shares is also the approval to replace an older key on a host.
      replace: true,
    });
    expect(fleetSignInRequest(INSTANCE, { id: "k", credentialScope: "fleet-brokered" })?.mode).toBe(
      "fleet-brokered",
    );
    expect(fleetSignInRequest(INSTANCE, { id: "b" })).toBeUndefined();
    expect(fleetSignInRequest(INSTANCE, { id: "b", credentialScope: "per-host" })).toBeUndefined();
  });

  it("gives an operation one row per host in fleet order, with what each waits on", () => {
    for (const operation of FAKE_FLEET_OPERATIONS) {
      const rows = fleetOperationRows(operation, FAKE_FLEET_MEMBERS);
      expect(
        rows
          .map((row) => row.environmentId)
          .slice()
          .sort(),
      ).toEqual(Object.keys(operation.hosts).slice().sort());
      const order = FAKE_FLEET_MEMBERS.map((member) => member.environmentId as string);
      expect(rows.map((row) => row.environmentId)).toEqual(
        rows
          .map((row) => row.environmentId)
          .slice()
          .sort((a, b) => order.indexOf(a) - order.indexOf(b)),
      );
      for (const row of rows) {
        expect(row.waitingOn).toBe(operation.hosts[row.environmentId]?.interaction);
        expect(row.name).toBe(
          FAKE_FLEET_MEMBERS.find((member) => member.environmentId === row.environmentId)?.name ??
            row.environmentId,
        );
      }
    }
  });

  it("gives each agents-by-hosts cell one status and each repair one primary action", () => {
    const providers = FAKE_FLEET_HOST_RECORDS.flatMap((record) => record.providers);
    const statuses = new Set(providers.map(fleetAgentStatus));
    expect(statuses.has("needs-sign-in") || statuses.has("ready")).toBe(true);
    expect(fleetAgentStatus(undefined)).toBe("absent");
    expect(
      repairPrimaryAction({
        kind: "provider.auth",
        subject: {},
        facts: {},
        actions: ["retry", "sign-in"],
      }),
    ).toBe("sign-in");
    expect(
      repairPrimaryAction({ kind: "provider.version", subject: {}, facts: {}, actions: [] }),
    ).toBeUndefined();
  });

  it("labels providers from what the host says, never from a client list", () => {
    expect(providerLabel({ driver: "newAgent" as never, displayName: "New Agent" })).toBe(
      "New Agent",
    );
    expect(providerLabel({ driver: "newAgent" as never })).toBe("newAgent");
  });

  it("puts route lines inside one subscription with their windows and actions", () => {
    const limits = {
      windows: [usageWindow("5h", "plan"), usageWindow("monthly", "api"), usageWindow("weekly")],
      routes: [
        route("plan", { kind: "plan" }),
        route("api", { setup: { state: "needs-setup", methodId: "api-key" }, selectable: false }),
        route("vibe"),
      ],
    };
    expect(
      burnRouteLines(limits, "vibe").map((line) => [
        line.route.id,
        line.windows.map((w) => w.id),
        line.isDefault,
        line.actions,
      ]),
    ).toEqual([
      ["plan", ["5h"], false, ["use-by-default"]],
      ["api", ["monthly"], false, ["set-up"]],
      ["vibe", [], true, []],
    ]);
    expect(burnRouteLines(limits, "api").find((line) => line.isDefault)?.route.id).toBe("plan");
    expect(burnRouteLines({ windows: [] }, undefined)).toEqual([]);
  });

  it("offers a route picker only when a turn has a choice", () => {
    expect(routePickerOptions([route("plan")], undefined, undefined)).toEqual({
      options: [],
      selected: undefined,
    });
    const routes = [route("plan"), route("api"), route("off", { selectable: false })];
    expect(routePickerOptions(routes, undefined, "api").selected).toBe("api");
    expect(routePickerOptions(routes, "plan", "api").selected).toBe("plan");
    expect(routePickerOptions(routes, "off", undefined).options.map((r) => r.id)).toEqual([
      "plan",
      "api",
    ]);
  });

  it("maps every failure of a fleet call to one FleetError", () => {
    const fleet = new FleetError({ reason: "not-found", detail: "gone" });
    expect(toFleetError(fleet)).toBe(fleet);
    expect(
      toFleetError(new ProviderSetupError({ instanceId: INSTANCE, operation: "x", detail: "bad" })),
    ).toMatchObject({ reason: "failed", detail: "bad" });
    expect(
      toFleetError(
        new EnvironmentAuthorizationError({ message: "no", requiredScope: "orchestration:read" }),
      ).reason,
    ).toBe("refused");
    expect(toFleetError("lost").reason).toBe("unavailable");
  });

  it("names the hosts a shared sign-in left behind, and retries just them with replacing", () => {
    const VIBE = ProviderInstanceId.make("mistral");
    const share = (hosts: FleetOperation["hosts"], phase: FleetOperation["phase"] = "partial") =>
      ({
        id: "fleet-b547ce4240daf85c36d087a72b6ae38b",
        request: {
          kind: "credential.propagate",
          instanceId: VIBE,
          methodId: "browser-auth-delegated",
          mode: "fleet-replicable",
        },
        hosts,
        phase,
      }) as unknown as FleetOperation;
    const [apex, p1, mack, macked] = ["apex", "p1", "mack", "macked"].map((id) =>
      EnvironmentId.make(id),
    ) as [EnvironmentId, EnvironmentId, EnvironmentId, EnvironmentId];
    const differs =
      "This host has a different credential than the approval replaces; approve replacing it again.";
    // The rc9 share: apex and p1 took it, both Macs kept their older keys.
    const left = shareLeftBehind(
      share({
        [apex]: { phase: "succeeded" },
        [p1]: { phase: "succeeded" },
        [mack]: { phase: "needs-user", detail: differs },
        [macked]: { phase: "needs-user", detail: differs },
      } as FleetOperation["hosts"]),
    );
    expect(left).toEqual({
      hosts: [mack, macked],
      detail: differs,
      retry: {
        kind: "credential.propagate",
        instanceId: VIBE,
        methodId: "browser-auth-delegated",
        mode: "fleet-replicable",
        replace: true,
      },
    });
    // Still working, all done, or cancelled by the user: nothing to show.
    expect(
      shareLeftBehind(
        share({
          [apex]: { phase: "succeeded" },
          [mack]: { phase: "running" },
          [macked]: { phase: "needs-user" },
        } as FleetOperation["hosts"]),
      ),
    ).toBeNull();
    expect(
      shareLeftBehind(share({ [apex]: { phase: "succeeded" } } as FleetOperation["hosts"])),
    ).toBeNull();
    expect(
      shareLeftBehind(
        share({ [mack]: { phase: "needs-user" } } as FleetOperation["hosts"], "cancelled"),
      ),
    ).toBeNull();
  });
});
