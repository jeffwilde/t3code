import {
  EnvironmentId,
  ProviderDriverKind,
  ProviderInstanceId,
  type FleetHostRecord,
  type FleetMember,
  type FleetOperation,
  type FleetOperationHost,
  type FleetOperationRespondInput,
  type FleetOperationStartInput,
  type ProviderAuthInteraction,
} from "@t3tools/contracts";

/**
 * A scripted three-host fleet for fakes and tests (`T3CODE_FLEET_FAKES=1`, client fakes). It covers
 * every host-record status, a running and a partial operation, and a sign-in that emits each
 * interaction kind, `code` included. Pure data and pure transitions; callers keep the state.
 */

const env = (id: string) => EnvironmentId.make(id);
const instance = (id: string) => ProviderInstanceId.make(id);
const driver = (id: string) => ProviderDriverKind.make(id);

export const FAKE_FLEET_ALPHA = env("fake-host-alpha");
const FAKE_FLEET_BETA = env("fake-host-beta");
const FAKE_FLEET_GAMMA = env("fake-host-gamma");

const OBSERVED_AT = "2026-12-03T12:00:00.000Z";

export const FAKE_FLEET_MEMBERS: ReadonlyArray<FleetMember> = [
  {
    environmentId: FAKE_FLEET_ALPHA,
    name: "alpha",
    origin: "https://alpha.fleet.invalid",
    hostKeyFingerprint: "hk-alpha",
  },
  {
    environmentId: FAKE_FLEET_BETA,
    name: "beta",
    origin: "https://beta.fleet.invalid",
    hostKeyFingerprint: "hk-beta",
  },
  // Not linked yet: no pinned key.
  { environmentId: FAKE_FLEET_GAMMA, name: "gamma", origin: "https://gamma.fleet.invalid" },
];

export const FAKE_FLEET_HOST_RECORDS: ReadonlyArray<FleetHostRecord> = [
  {
    environmentId: FAKE_FLEET_ALPHA,
    name: "alpha",
    observedAt: OBSERVED_AT,
    serverVersion: "0.1.14",
    installation: {
      route: { id: "example-declared", label: "Example declared installation" },
      evidence: {
        executableRealPath: "/nix/store/00000000000000000000000000000000-server/lib/t3/t3",
        storePrefix: "/nix/store",
        serviceManager: "launchd",
        readOnly: true,
      },
      configOwnership: "declared",
      skillHashes: { "example-provider-upgrade": "sha256-0000", "example-hosts": "sha256-1111" },
      declarationTrusted: true,
    },
    change: {
      policy: {
        push: "pull-request",
        deploy: "ask",
        perKind: { "provider.version": { push: "merge", deploy: "automatic" } },
      },
      deployedRevision: "0123456789abcdef",
      lastDeploy: { revision: "0123456789abcdef", phase: "deployed", finishedAt: OBSERVED_AT },
    },
    providers: [
      {
        instanceId: instance("codex"),
        driver: driver("codex"),
        enabled: true,
        installed: true,
        version: "0.130.0",
        auth: { status: "authenticated", scope: "fleet-brokered", account: "Plus account" },
        routes: [
          { id: "plan", setupState: "ready" },
          { id: "included-api", setupState: "needs-setup" },
        ],
      },
      {
        instanceId: instance("claudeAgent"),
        driver: driver("claudeAgent"),
        enabled: true,
        installed: true,
        version: "2.1.280",
        auth: { status: "authenticated", scope: "fleet-replicable", keyFingerprint: "kf-claude" },
        routes: [
          { id: "plan", setupState: "ready" },
          { id: "included-api", setupState: "unreported" },
        ],
      },
      {
        instanceId: instance("cursor"),
        driver: driver("cursor"),
        enabled: true,
        installed: true,
        version: "1.0.92",
        wantedVersion: "1.0.100",
        upstreamLatest: "1.0.101",
        auth: { status: "unauthenticated" },
        repair: [
          {
            kind: "provider.version",
            subject: {
              environmentId: FAKE_FLEET_ALPHA,
              instanceId: instance("cursor"),
              driver: driver("cursor"),
            },
            facts: { installed: "1.0.92", declared: "1.0.100", manager: "nix-store" },
            actions: ["fix-with-agent"],
          },
          {
            kind: "provider.auth",
            subject: { environmentId: FAKE_FLEET_ALPHA, instanceId: instance("cursor") },
            facts: { status: "unauthenticated" },
            actions: ["sign-in"],
          },
        ],
      },
    ],
  },
  {
    environmentId: FAKE_FLEET_BETA,
    name: "beta",
    observedAt: OBSERVED_AT,
    serverVersion: "0.1.14",
    installation: {
      evidence: {
        executableRealPath: "/usr/local/lib/node_modules/t3/dist/bin.mjs",
        serviceManager: "systemd-user",
        packageManager: "npm",
        readOnly: false,
      },
      configOwnership: "app-owned",
      skillHashes: {},
      declarationTrusted: false,
    },
    change: {
      policy: { push: "pull-request", deploy: "ask" },
      lastDeploy: {
        revision: "fedcba9876543210",
        phase: "failed",
        finishedAt: OBSERVED_AT,
        detail: "The service did not restart.",
      },
    },
    providers: [
      {
        instanceId: instance("codex"),
        driver: driver("codex"),
        enabled: true,
        installed: true,
        version: "0.130.0",
        auth: { status: "authenticated", scope: "fleet-brokered", account: "Plus account" },
      },
      {
        instanceId: instance("claudeAgent"),
        driver: driver("claudeAgent"),
        enabled: true,
        installed: true,
        auth: { status: "unknown" },
      },
      {
        instanceId: instance("mistral"),
        driver: driver("mistral"),
        enabled: true,
        installed: true,
        version: "2.0.0",
        auth: { status: "authenticated", scope: "fleet-replicable", keyFingerprint: "kf-mistral" },
        routes: [
          { id: "vibe", setupState: "ready" },
          { id: "api", setupState: "unavailable" },
        ],
      },
    ],
  },
  {
    environmentId: FAKE_FLEET_GAMMA,
    name: "gamma",
    observedAt: OBSERVED_AT,
    serverVersion: "0.1.12",
    installation: {
      evidence: { executableRealPath: "/opt/robocode/t3", readOnly: false },
      configOwnership: "app-owned",
      skillHashes: {},
      // A declaration was found in a path the server user can write, so it was ignored.
      declarationTrusted: false,
    },
    change: { policy: { push: "pull-request", deploy: "automatic" } },
    providers: [
      {
        instanceId: instance("codex"),
        driver: driver("codex"),
        enabled: true,
        installed: true,
        version: "0.129.0",
        auth: { status: "unauthenticated", scope: "per-host" },
        repair: [
          {
            kind: "provider.auth",
            subject: { environmentId: FAKE_FLEET_GAMMA, instanceId: instance("codex") },
            facts: { status: "unauthenticated", scope: "per-host" },
            actions: ["sign-in"],
          },
        ],
      },
      {
        instanceId: instance("claudeAgent"),
        driver: driver("claudeAgent"),
        enabled: false,
        installed: false,
        auth: { status: "unknown" },
        repair: [
          {
            kind: "provider.missing",
            subject: { environmentId: FAKE_FLEET_GAMMA, driver: driver("claudeAgent") },
            facts: { installed: "no" },
            actions: ["fix-with-agent", "retry"],
          },
        ],
      },
    ],
  },
];

const requestedBy = { approver: "owner phone", expiresAt: "2026-12-03T13:00:00.000Z" };

export const FAKE_FLEET_OPERATIONS: ReadonlyArray<FleetOperation> = [
  {
    id: "fake-op-running",
    kind: "agent.enable",
    request: { kind: "agent.enable", driver: driver("mistral") },
    requestedBy,
    createdAt: OBSERVED_AT,
    coordinator: FAKE_FLEET_ALPHA,
    hosts: {
      [FAKE_FLEET_ALPHA]: { phase: "succeeded" },
      [FAKE_FLEET_BETA]: { phase: "running", detail: "Installing" },
      [FAKE_FLEET_GAMMA]: {
        phase: "needs-user",
        interaction: {
          type: "approval",
          id: "approve-gamma",
          summary: "Enable Mistral on gamma",
          revision: "0123456789abcdef",
        },
      },
    },
    phase: "running",
  },
  {
    id: "fake-op-partial",
    kind: "settings.change",
    request: { kind: "settings.change", patch: { linkedEnvironmentsEnabled: true } },
    requestedBy,
    createdAt: OBSERVED_AT,
    coordinator: FAKE_FLEET_ALPHA,
    hosts: {
      [FAKE_FLEET_ALPHA]: { phase: "succeeded" },
      [FAKE_FLEET_BETA]: { phase: "failed", detail: "The host stopped responding." },
      [FAKE_FLEET_GAMMA]: { phase: "skipped", detail: "Not linked yet." },
    },
    phase: "partial",
  },
  {
    id: "fake-op-share-failed",
    kind: "credential.propagate",
    request: {
      kind: "credential.propagate",
      instanceId: instance("claudeAgent"),
      methodId: "claude-host-login",
      mode: "fleet-replicable",
    },
    requestedBy,
    createdAt: OBSERVED_AT,
    coordinator: FAKE_FLEET_ALPHA,
    hosts: {
      [FAKE_FLEET_ALPHA]: { phase: "succeeded" },
      [FAKE_FLEET_BETA]: {
        phase: "failed",
        detail: "The credential does not match the approved one.",
      },
      [FAKE_FLEET_GAMMA]: { phase: "succeeded" },
    },
    phase: "partial",
  },
];

/** The sign-in a fake coordinator runs: each kind in turn, `code` included. */
export const FAKE_FLEET_AUTH_INTERACTIONS: ReadonlyArray<ProviderAuthInteraction> = [
  {
    type: "browser",
    id: "fake-browser",
    url: "https://provider.example/sign-in",
    requiresConsent: false,
  },
  {
    type: "code",
    id: "fake-code",
    url: "https://provider.example/sign-in",
    label: "Paste the code the page shows",
  },
  {
    type: "deviceCode",
    id: "fake-device-code",
    url: "https://provider.example/device",
    userCode: "ABCD-EFGH",
  },
  {
    type: "credentials",
    id: "fake-credentials",
    fields: [{ name: "apiKey", label: "API key", secret: true }],
  },
  { type: "terminal", id: "fake-terminal", output: "Waiting for sign-in\r\n" },
];

const signInStep = (index: number): FleetOperationHost => ({
  phase: "needs-user",
  interaction: {
    type: "provider-auth",
    id: FAKE_FLEET_AUTH_INTERACTIONS[index]!.id,
    instanceId: instance("codex"),
    interaction: FAKE_FLEET_AUTH_INTERACTIONS[index]!,
  },
});

const ASK_FIRST = new Set(["config.change-request", "host.add", "host.remove", "policy.change"]);

/** A new operation as the fake coordinator (alpha) starts it. */
export function startFakeFleetOperation(
  id: string,
  input: FleetOperationStartInput,
  createdAt: string,
): FleetOperation {
  const targets = input.hosts ?? FAKE_FLEET_MEMBERS.map((member) => member.environmentId);
  const request = input.request;
  const kind = request.kind;
  const hosts: Record<EnvironmentId, FleetOperationHost> = {};
  for (const host of targets) {
    if (kind === "credential.propagate" || kind === "credential.rotate") {
      hosts[host] = host === FAKE_FLEET_ALPHA ? signInStep(0) : { phase: "pending" };
    } else if (ASK_FIRST.has(kind) && host === FAKE_FLEET_ALPHA) {
      hosts[host] = {
        phase: "needs-user",
        interaction: { type: "approval", id: `approve-${id}`, summary: `Apply ${kind}` },
      };
    } else {
      hosts[host] = { phase: "pending" };
    }
  }
  return {
    id,
    kind,
    request: input.request,
    requestedBy: { approver: "owner phone" },
    createdAt,
    coordinator: FAKE_FLEET_ALPHA,
    hosts,
    phase: "running",
  };
}

const settle = (operation: FleetOperation): FleetOperation => {
  const phases = Object.values(operation.hosts).map((host) => host.phase);
  if (phases.some((phase) => phase === "pending" || phase === "running" || phase === "needs-user"))
    return operation;
  const failed = phases.filter((phase) => phase === "failed").length;
  return {
    ...operation,
    phase: failed === 0 ? "succeeded" : failed === phases.length ? "failed" : "partial",
  };
};

/** Answers one host's interaction: the sign-in moves to its next kind, then every host succeeds. */
export function respondFakeFleetOperation(
  operation: FleetOperation,
  input: FleetOperationRespondInput,
): FleetOperation | undefined {
  const host = operation.hosts[input.environmentId];
  if (host?.interaction === undefined || host.interaction.id !== input.interactionId)
    return undefined;
  if (input.response.type === "approval" && !input.response.approved) {
    return settle({
      ...operation,
      hosts: {
        ...operation.hosts,
        [input.environmentId]: { phase: "skipped", detail: "Declined" },
      },
    });
  }
  const step = FAKE_FLEET_AUTH_INTERACTIONS.findIndex((item) => item.id === input.interactionId);
  if (step >= 0 && step + 1 < FAKE_FLEET_AUTH_INTERACTIONS.length) {
    return {
      ...operation,
      hosts: { ...operation.hosts, [input.environmentId]: signInStep(step + 1) },
    };
  }
  const hosts: Record<EnvironmentId, FleetOperationHost> = {};
  for (const [id, entry] of Object.entries(operation.hosts) as Array<
    [EnvironmentId, FleetOperationHost]
  >) {
    hosts[id] =
      id === input.environmentId || entry.phase === "pending" || entry.phase === "running"
        ? { phase: "succeeded" }
        : entry;
  }
  return settle({ ...operation, hosts });
}

export function cancelFakeFleetOperation(operation: FleetOperation): FleetOperation {
  return operation.phase === "running" ? { ...operation, phase: "cancelled" } : operation;
}
