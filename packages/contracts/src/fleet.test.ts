import { describe, expect, it } from "@effect/vitest";
import * as Schema from "effect/Schema";

import { AuthStandardClientScopes } from "./auth.ts";
import { ExecutionEnvironmentCapabilities } from "./environment.ts";
import {
  FLEET_OPERATION_REQUIRED_SCOPES,
  fleetOperationRequiredScopes,
  FleetHostRecord,
  FleetOperation,
  FleetOperationStartInput,
  InstallationDeclaration,
} from "./fleet.ts";
import { ProviderInstanceConfig } from "./providerInstance.ts";
import { ProviderAuthMethod, ProviderAuthStartInput, ProviderAuthState } from "./providerSetup.ts";
import { ServerProviderUsageLimits } from "./providerUsageLimits.ts";
import { ServerProviderVersionAdvisory } from "./server.ts";

const decode = <S extends Schema.Top>(schema: S) =>
  Schema.decodeUnknownSync(schema as never) as (input: unknown) => S["Type"];

describe("fleet contracts", () => {
  it("decodes old sign-in payloads and drops what a newer host adds", () => {
    const method = { id: "m", name: "Sign in", description: null, type: "agent" };
    expect(decode(ProviderAuthMethod)(method)).toEqual(method);
    expect(
      decode(ProviderAuthMethod)({
        ...method,
        credentialScope: "fleet-replicable",
        preferred: true,
      }),
    ).toEqual({ ...method, credentialScope: "fleet-replicable", preferred: true });
    expect(decode(ProviderAuthMethod)({ ...method, credentialScope: "galaxy" })).toEqual(method);

    const state = {
      instanceId: "claudeAgent",
      phase: "waiting",
      flowId: "f",
      authorizationUrl: "https://claude.example/sign-in",
      expiresAt: null,
      message: null,
    };
    const code = { type: "code", id: "c", url: "https://claude.example/sign-in", label: "Code" };
    expect(decode(ProviderAuthState)({ ...state, interaction: code }).interaction).toEqual(code);
    expect(
      "interaction" in
        decode(ProviderAuthState)({ ...state, interaction: { type: "hologram", id: "h" } }),
    ).toBe(false);

    expect(
      decode(ProviderAuthStartInput)({
        instanceId: "codex",
        interactionKinds: ["code", "telepathy"],
      }),
    ).toEqual({ instanceId: "codex", interactionKinds: ["code"] });
  });

  it("keeps burn routes beside the old usage shape", () => {
    const window = { id: "five-hour", kind: "session", label: "5h", usedPercent: 10 };
    const limits = decode(ServerProviderUsageLimits)({
      checkedAt: "2026-12-03T12:00:00.000Z",
      windows: [window, { ...window, id: "credits", routeId: "included-api" }],
      routes: [
        {
          id: "included-api",
          kind: "included-api",
          label: "Included API",
          windowIds: ["credits"],
          setup: { state: "needs-setup", methodId: "api-key" },
          credentialScope: "fleet-replicable",
          selectable: false,
        },
        {
          id: "warp",
          kind: "warp-drive",
          label: "Warp",
          windowIds: [],
          setup: { state: "ready" },
          credentialScope: "per-host",
          selectable: true,
        },
      ],
    });
    expect(limits.windows[0]).toEqual(window);
    expect(limits.windows[1]?.routeId).toBe("included-api");
    expect(limits.routes?.map((route) => route.id)).toEqual(["included-api"]);

    expect(
      decode(ProviderInstanceConfig)({ driver: "codex", defaultRouteId: "included-api" })
        .defaultRouteId,
    ).toBe("included-api");
  });

  it("carries evidence and a repair descriptor where the product used to send prose", () => {
    const advisory = {
      status: "behind_latest",
      currentVersion: "1.0.92",
      latestVersion: "1.0.100",
      updateCommand: null,
      canUpdate: false,
      checkedAt: null,
      message: null,
    };
    expect(decode(ServerProviderVersionAdvisory)(advisory)).toEqual(advisory);
    const repaired = decode(ServerProviderVersionAdvisory)({
      ...advisory,
      evidence: { manager: "nix-store", storePrefix: "/nix/store", readOnly: true },
      repair: {
        kind: "provider.version",
        subject: { driver: "cursor" },
        facts: { installed: "1.0.92", declared: "1.0.100" },
        actions: ["fix-with-agent", "levitate"],
      },
    });
    expect(repaired.evidence?.manager).toBe("nix-store");
    expect(repaired.repair?.actions).toEqual(["fix-with-agent"]);

    expect(
      decode(ExecutionEnvironmentCapabilities)({
        installationEvidence: { executableRealPath: "/nix/store/x/bin/t3", readOnly: true },
        fleet: true,
      }),
    ).toMatchObject({ fleet: true, installationEvidence: { readOnly: true } });
  });

  it("decodes declarations, host records and operations", () => {
    expect(
      decode(InstallationDeclaration)({
        schemaVersion: 1,
        configOwnership: "declared",
        changePolicy: {
          push: "pull-request",
          deploy: "ask",
          perKind: { "provider.version": { push: "merge", deploy: "automatic" } },
        },
        skills: [
          {
            id: "upgrade",
            path: "skills/upgrade/SKILL.md",
            handles: ["provider.version", "future.kind"],
          },
        ],
      }).skills?.[0]?.handles,
    ).toEqual(["provider.version"]);

    const record = decode(FleetHostRecord)({
      environmentId: "host-a",
      name: "a",
      observedAt: "2026-12-03T12:00:00.000Z",
      serverVersion: "0.1.14",
      installation: {
        evidence: { executableRealPath: "/opt/t3", readOnly: false },
        configOwnership: "app-owned",
        skillHashes: {},
        declarationTrusted: false,
      },
      change: { policy: { push: "pull-request", deploy: "ask" } },
      providers: [
        {
          instanceId: "codex",
          driver: "codex",
          enabled: true,
          installed: true,
          auth: { status: "authenticated", scope: "fleet-brokered" },
          routes: [{ id: "plan", setupState: "ready" }],
        },
      ],
    });
    expect(record.providers[0]?.auth.scope).toBe("fleet-brokered");
    expect(
      decode(FleetHostRecord)({
        ...record,
        hostKeys: { signing: { kty: "EC" }, sealing: { kty: "OKP" } },
        credentials: [
          { credentialId: "codex-chatgpt", mode: "fleet-brokered", custodian: "host-a" },
        ],
      }).credentials?.[0]?.custodian,
    ).toBe("host-a");

    const deploying = decode(FleetHostRecord)({
      ...record,
      change: {
        policy: { push: "merge", deploy: "automatic" },
        lastDeploy: { phase: "waiting-for-idle", finishedAt: "2026-12-03T12:00:00.000Z" },
      },
    });
    expect(deploying.change.lastDeploy?.phase).toBe("waiting-for-idle");
    expect(deploying.change.lastDeploy?.revision).toBeUndefined();
    const newerDeployService = decode(FleetHostRecord)({
      ...record,
      change: {
        policy: { push: "merge", deploy: "automatic" },
        deployedRevision: "0123456789abcdef",
        lastDeploy: {
          revision: "0123456789abcdef",
          phase: "rolling-back",
          finishedAt: "2026-12-03T12:00:00.000Z",
        },
      },
    });
    expect(newerDeployService.change.lastDeploy).toBeUndefined();
    expect(newerDeployService.change.deployedRevision).toBe("0123456789abcdef");

    const policyChange = decode(FleetOperationStartInput)({
      request: { kind: "policy.change", policy: { push: "merge", deploy: "ask" } },
      proof: { approval: "fake-approval" },
    });
    expect(policyChange.request.kind).toBe("policy.change");
    expect(FLEET_OPERATION_REQUIRED_SCOPES["policy.change"]).toEqual(
      FLEET_OPERATION_REQUIRED_SCOPES["host.remove"],
    );
    // A member receives the fleet's credentials, so adding one takes an owner-grade session.
    expect(FLEET_OPERATION_REQUIRED_SCOPES["host.add"]).toEqual(AuthStandardClientScopes);
    // A settings body needs what the same patch needs on one host, here project scripts.
    expect(
      fleetOperationRequiredScopes({
        kind: "settings.change",
        patch: { defaultProjectScripts: [] },
      }),
    ).toContain("orchestration:operate");

    const start = decode(FleetOperationStartInput)({
      request: { kind: "settings.change", patch: { linkedEnvironmentsEnabled: true } },
      proof: { approval: "fake-approval" },
    });
    const operation = decode(FleetOperation)({
      id: "op",
      kind: start.request.kind,
      request: start.request,
      requestedBy: { approver: "owner phone" },
      createdAt: "2026-12-03T12:00:00.000Z",
      coordinator: "host-a",
      hosts: {
        "host-a": { phase: "succeeded" },
        "host-c": { phase: "failed", reason: "identity-changed" },
        "host-d": { phase: "failed", reason: "solar-flare" },
        "host-b": {
          phase: "needs-user",
          interaction: { type: "approval", id: "approve", summary: "Apply settings.change" },
        },
      },
      phase: "running",
    });
    expect(operation.hosts["host-b" as never]?.interaction?.type).toBe("approval");
    expect(operation.hosts["host-c" as never]?.reason).toBe("identity-changed");
    expect("reason" in (operation.hosts["host-d" as never] ?? {})).toBe(false);
  });
});
