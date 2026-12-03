import { describe, expect, it } from "vite-plus/test";

import {
  attachMissingHostsViaService,
  type AttachServiceConfig,
} from "./fleet/adapters/attach-service/attachService.ts";
import {
  configureFleetAttachService,
  decodeFleetPersistedGrants,
  divideFleetHosts,
  encodeFleetPersistedGrants,
  FLEET_GRANT_RETRY_MS,
  FLEET_PERSISTED_HOLD_MS,
  fleetApplyGrantOutcome,
  fleetAttachPassComplete,
  fleetAttachUrl,
  fleetClaimGrantAttempt,
  fleetHostSessionSettled,
  fleetPairingWriteAllowed,
  fleetPersistPairing,
  fleetRecentPersistedIds,
  fleetReleaseGrantRun,
  fleetSignInGeneration,
  fleetTargetDocumentFromText,
  noteFleetSignIn,
  probeFleetGrant,
  selectFleetHostsToAttach,
  selectMissingFleetHosts,
  type FleetGrantBooks,
  type FleetGrantLedger,
} from "./fleetAttach.ts";

const attachConfig: AttachServiceConfig = { port: "9444", path: "/v1/fleet/attach" };
const origin = "https://macked.fleet.test:9443";

it("keeps the old attach names working only once the installation configures the service", async () => {
  expect(fleetAttachUrl(origin)).toBeNull();
  expect(await probeFleetGrant(origin, async () => new Response("", { status: 401 }))).toBe(false);
  configureFleetAttachService(attachConfig);
  try {
    expect(fleetAttachUrl(origin)).toBe("https://macked.fleet.test:9444/v1/fleet/attach");
    expect(await probeFleetGrant(origin, async () => new Response("", { status: 401 }))).toBe(true);
  } finally {
    configureFleetAttachService(null);
  }
});

it("leaves saved hosts alone", () => {
  const targets = [
    { environmentId: "saved", origin },
    { environmentId: "new", origin: "https://apex.fleet.test:9443" },
  ];
  expect(selectMissingFleetHosts(targets, new Set(["saved"]))).toEqual([targets[1]]);
});

it("reattaches a saved computer that is not connected and leaves a live one alone", () => {
  const targets = [
    { environmentId: "live", origin },
    { environmentId: "down", origin: "https://apex.fleet.test:9443" },
    { environmentId: "new", origin: "https://mack.fleet.test:9443" },
  ];
  expect(selectFleetHostsToAttach(targets, new Set(["live", "down"]), new Set(["live"]))).toEqual([
    targets[1],
    targets[2],
  ]);
});

const four = [
  { environmentId: "macked", origin: "https://macked.fleet.test:9443" },
  { environmentId: "apex", origin: "https://apex.fleet.test:9443" },
  { environmentId: "mack", origin: "https://mack.fleet.test:9443" },
  { environmentId: "p1", origin: "https://p1.fleet.test:9443" },
] as const;

it("names an offline saved host and does not ask for a new pair", async () => {
  const plan = await divideFleetHosts({
    targets: four,
    savedEnvironmentIds: new Set(["macked", "p1"]),
    connectedEnvironmentIds: new Set(["macked"]),
    savedOrigins: new Map([
      ["macked", four[0].origin],
      ["p1", four[3].origin],
    ]),
    probe: async (origin) => !origin.includes("://p1."),
  });
  expect(plan.keep).toEqual(["macked"]);
  expect(plan.attach.map((host) => host.environmentId)).toEqual(["apex", "mack"]);
  expect(plan.offline).toEqual([{ environmentId: "p1", label: "p1" }]);
});

it("keeps a fresh live connection when its attach grant is down", async () => {
  const probed: string[] = [];
  const plan = await divideFleetHosts({
    targets: [four[0], four[3]],
    savedEnvironmentIds: new Set(["macked", "p1"]),
    connectedEnvironmentIds: new Set(["macked"]),
    savedOrigins: new Map([
      ["macked", four[0].origin],
      ["p1", four[3].origin],
    ]),
    probe: async (origin) => {
      probed.push(origin);
      return false;
    },
  });
  expect(plan.keep).toEqual(["macked"]);
  expect(plan.attach).toEqual([]);
  expect(plan.offline).toEqual([{ environmentId: "p1", label: "p1" }]);
  expect(probed).toEqual([four[3].origin]);
});

it("does not mint again while a saved pair is waiting for its session", async () => {
  const probed: string[] = [];
  const plan = await divideFleetHosts({
    targets: [four[0]],
    savedEnvironmentIds: new Set(["macked"]),
    connectedEnvironmentIds: new Set(),
    savedOrigins: new Map([["macked", four[0].origin]]),
    settlingEnvironmentIds: new Set(["macked"]),
    probe: async (origin) => {
      probed.push(origin);
      return true;
    },
  });
  expect(plan.keep).toEqual(["macked"]);
  expect(plan.attach).toEqual([]);
  expect(plan.offline).toEqual([]);
  expect(probed).toEqual([]);
  expect(fleetHostSessionSettled({ connected: false, sessionId: "session" })).toBe(false);
  expect(fleetHostSessionSettled({ connected: true, sessionId: null })).toBe(false);
  expect(fleetHostSessionSettled({ connected: true, sessionId: "session" })).toBe(true);
  expect(fleetAttachPassComplete({ attachRemaining: 0, offline: 0, awaitingSession: 1 })).toBe(
    false,
  );
  expect(fleetAttachPassComplete({ attachRemaining: 0, offline: 0, awaitingSession: 0 })).toBe(
    true,
  );
  expect(fleetPairingWriteAllowed({ active: false, signedIn: true })).toBe(false);
  expect(fleetPairingWriteAllowed({ active: true, signedIn: false })).toBe(false);
  expect(fleetPairingWriteAllowed({ active: true, signedIn: true })).toBe(true);
});

it("keeps a reconnecting saved host and does not mint on the next ticker pass", async () => {
  const probed: string[] = [];
  const savedOrigins = new Map([
    ["macked", four[0].origin],
    ["apex", four[1].origin],
  ]);
  const probe = async (origin: string) => {
    probed.push(origin);
    return true;
  };
  const first = await divideFleetHosts({
    targets: [four[0], four[1], four[3]],
    savedEnvironmentIds: new Set(["macked", "apex", "p1"]),
    connectedEnvironmentIds: new Set(),
    savedOrigins,
    connectionPhases: new Map([
      ["macked", "reconnecting"],
      ["apex", "connecting"],
      ["p1", "error"],
    ]),
    probe,
  });
  expect(first.keep).toEqual(["macked", "apex"]);
  expect(first.attach.map((host) => host.environmentId)).toEqual(["p1"]);
  expect(probed).toEqual([four[3].origin]);

  probed.length = 0;
  const second = await divideFleetHosts({
    targets: [four[0], four[1], four[3]],
    savedEnvironmentIds: new Set(["macked", "apex", "p1"]),
    connectedEnvironmentIds: new Set(),
    savedOrigins,
    connectionPhases: new Map([
      ["macked", "reconnecting"],
      ["apex", "connecting"],
      ["p1", "error"],
    ]),
    grantLedger: {
      activeAttemptIds: new Set(first.attach.map((host) => host.environmentId)),
      persistedEnvironmentIds: new Set(),
      failedAtUnixMs: new Map(),
      failureSignInGeneration: new Map(),
      nowUnixMs: 0,
      signInGeneration: 0,
    },
    probe,
  });
  expect(second.keep).toEqual(["macked", "apex", "p1"]);
  expect(second.attach).toEqual([]);
  expect(probed).toEqual([]);

  const stale = await divideFleetHosts({
    targets: [four[0]],
    savedEnvironmentIds: new Set(["macked"]),
    connectedEnvironmentIds: new Set(),
    savedOrigins: new Map([["macked", "https://old.fleet.test:9443"]]),
    connectionPhases: new Map([["macked", "reconnecting"]]),
    probe: async () => true,
  });
  expect(stale.keep).toEqual([]);
  expect(stale.attach).toEqual([four[0]]);
});

it("repairs a reachable host whose saved origin is not the approved one", async () => {
  const plan = await divideFleetHosts({
    targets: [four[0]],
    savedEnvironmentIds: new Set(["macked"]),
    connectedEnvironmentIds: new Set(["macked"]),
    savedOrigins: new Map([["macked", "https://old.fleet.test:9443"]]),
    probe: async () => true,
  });
  expect(plan.keep).toEqual([]);
  expect(plan.attach).toEqual([four[0]]);
  expect(plan.offline).toEqual([]);
});

function emptyBooks(): FleetGrantBooks {
  return {
    active: new Map(),
    persisted: [],
    failedAtUnixMs: new Map(),
    failureSignInGeneration: new Map(),
  };
}

function ledgerFrom(
  books: FleetGrantBooks,
  input: {
    readonly nowUnixMs: number;
    readonly signInGeneration: number;
    readonly retryAfterMs?: number;
  },
): FleetGrantLedger {
  return {
    activeAttemptIds: new Set(books.active.keys()),
    persistedEnvironmentIds: fleetRecentPersistedIds({
      records: books.persisted,
      nowUnixMs: input.nowUnixMs,
      approvedOrigins: new Map(four.map((host) => [host.environmentId, host.origin])),
    }),
    failedAtUnixMs: books.failedAtUnixMs,
    failureSignInGeneration: books.failureSignInGeneration,
    nowUnixMs: input.nowUnixMs,
    signInGeneration: input.signInGeneration,
    ...(input.retryAfterMs === undefined ? {} : { retryAfterMs: input.retryAfterMs }),
  };
}

describe("a grant attempt is in flight, persisted, or retryable", () => {
  it("holds only the run that claimed the host and does not post for another kick", async () => {
    const first = fleetClaimGrantAttempt({ active: new Map(), environmentId: "p1", run: 1 });
    expect(first.claimed).toBe(true);
    expect(first.active.get("p1")).toBe(1);
    const second = fleetClaimGrantAttempt({ active: first.active, environmentId: "p1", run: 2 });
    expect(second.claimed).toBe(false);
    expect(second.active.get("p1")).toBe(1);
    const clobber = fleetApplyGrantOutcome({
      books: { ...emptyBooks(), active: first.active },
      environmentId: "p1",
      run: 2,
      outcome: "persisted",
      origin: four[3].origin,
      nowUnixMs: 9,
      signInGeneration: 1,
    });
    expect(clobber.active.get("p1")).toBe(1);
    expect(clobber.persisted).toEqual([]);

    const posts: string[] = [];
    const settled: string[] = [];
    const skipped = await attachMissingHostsViaService({
      config: attachConfig,
      accessToken: "a".repeat(20),
      targets: [four[3]],
      savedEnvironmentIds: new Set(),
      fetchImpl: async () => {
        posts.push("post");
        return new Response("busy", { status: 503 });
      },
      claim: () => false,
      settle: (environmentId) => {
        settled.push(environmentId);
      },
      pair: async () => true,
    });
    expect(skipped).toEqual({ paired: 0, pending: 1 });
    expect(posts).toEqual([]);
    expect(settled).toEqual([]);

    const probed: string[] = [];
    const held = await divideFleetHosts({
      targets: [four[3]],
      savedEnvironmentIds: new Set(),
      connectedEnvironmentIds: new Set(),
      savedOrigins: new Map(),
      grantLedger: {
        activeAttemptIds: new Set(["p1"]),
        persistedEnvironmentIds: new Set(),
        failedAtUnixMs: new Map(),
        failureSignInGeneration: new Map(),
        nowUnixMs: 0,
        signInGeneration: 0,
      },
      probe: async (origin) => {
        probed.push(origin);
        return true;
      },
    });
    expect(held.keep).toEqual(["p1"]);
    expect(held.attach).toEqual([]);
    expect(probed).toEqual([]);
  });

  it("retries a 503 after the cadence and immediately when sign-in changes", async () => {
    let books = emptyBooks();
    const failedAt = 5_000;
    const first = await attachMissingHostsViaService({
      config: attachConfig,
      accessToken: "a".repeat(20),
      targets: [four[3]],
      savedEnvironmentIds: new Set(),
      fetchImpl: async () => new Response("busy", { status: 503 }),
      claim: (environmentId) => {
        const next = fleetClaimGrantAttempt({ active: books.active, environmentId, run: 1 });
        books = { ...books, active: next.active };
        return next.claimed;
      },
      settle: (environmentId, outcome) => {
        books = fleetApplyGrantOutcome({
          books,
          environmentId,
          run: 1,
          outcome,
          origin: four[3].origin,
          nowUnixMs: failedAt,
          signInGeneration: 1,
        });
      },
      pair: async () => true,
    });
    expect(first).toEqual({ paired: 0, pending: 1 });
    expect(books.active.size).toBe(0);
    expect(books.persisted).toEqual([]);
    expect(books.failedAtUnixMs.get("p1")).toBe(failedAt);
    expect(books.failureSignInGeneration.get("p1")).toBe(1);

    const during = await divideFleetHosts({
      targets: [four[3]],
      savedEnvironmentIds: new Set(),
      connectedEnvironmentIds: new Set(),
      savedOrigins: new Map(),
      grantLedger: ledgerFrom(books, {
        nowUnixMs: failedAt + FLEET_GRANT_RETRY_MS - 1,
        signInGeneration: 1,
      }),
      probe: async () => {
        throw new Error("probe");
      },
    });
    expect(during.keep).toEqual(["p1"]);
    expect(during.attach).toEqual([]);

    const probed: string[] = [];
    const ready = await divideFleetHosts({
      targets: [four[3]],
      savedEnvironmentIds: new Set(),
      connectedEnvironmentIds: new Set(),
      savedOrigins: new Map(),
      grantLedger: ledgerFrom(books, {
        nowUnixMs: failedAt + FLEET_GRANT_RETRY_MS,
        signInGeneration: 1,
      }),
      probe: async (origin) => {
        probed.push(origin);
        return true;
      },
    });
    expect(ready.attach).toEqual([four[3]]);
    expect(probed).toEqual([four[3].origin]);

    const resign = await divideFleetHosts({
      targets: [four[3]],
      savedEnvironmentIds: new Set(),
      connectedEnvironmentIds: new Set(),
      savedOrigins: new Map(),
      grantLedger: ledgerFrom(books, {
        nowUnixMs: failedAt + 1_000,
        signInGeneration: 2,
      }),
      probe: async () => true,
    });
    expect(resign.attach).toEqual([four[3]]);

    const paired: string[] = [];
    const second = await attachMissingHostsViaService({
      config: attachConfig,
      accessToken: "a".repeat(20),
      targets: [four[3]],
      savedEnvironmentIds: new Set(),
      fetchImpl: async () =>
        new Response(
          JSON.stringify({
            origin: four[3].origin,
            pairingUrl: `${four[3].origin}/pair#token=${"c".repeat(12)}`,
          }),
          { status: 200 },
        ),
      claim: (environmentId) => {
        const next = fleetClaimGrantAttempt({ active: books.active, environmentId, run: 2 });
        books = { ...books, active: next.active };
        return next.claimed;
      },
      settle: (environmentId, outcome) => {
        books = fleetApplyGrantOutcome({
          books,
          environmentId,
          run: 2,
          outcome,
          origin: four[3].origin,
          nowUnixMs: failedAt + FLEET_GRANT_RETRY_MS,
          signInGeneration: 1,
        });
      },
      pair: async (_pairingUrl, environmentId) => {
        paired.push(environmentId);
        return true;
      },
    });
    expect(second).toEqual({ paired: 1, pending: 0 });
    expect(paired).toEqual(["p1"]);
    expect(books.failedAtUnixMs.has("p1")).toBe(false);
    expect(books.persisted).toEqual([
      {
        environmentId: "p1",
        origin: four[3].origin,
        persistedAtUnixMs: failedAt + FLEET_GRANT_RETRY_MS,
      },
    ]);
  });

  it("does not mint a recent persisted pair on restart and still repairs a stale origin", async () => {
    const persistedAt = 10_000;
    const records = [
      { environmentId: "p1", origin: four[3].origin, persistedAtUnixMs: persistedAt },
    ];
    const encoded = encodeFleetPersistedGrants(records);
    expect(encoded).not.toContain("token");
    expect(decodeFleetPersistedGrants(encoded)).toEqual(records);
    expect(decodeFleetPersistedGrants("not-json")).toEqual([]);
    const noisy = decodeFleetPersistedGrants(
      JSON.stringify({
        version: 1,
        grants: [{ ...records[0], accessToken: "drop-me" }],
      }),
    );
    expect(noisy).toEqual(records);
    expect(JSON.stringify(noisy)).not.toContain("drop-me");

    const recent = fleetRecentPersistedIds({
      records,
      nowUnixMs: persistedAt + 60_000,
      approvedOrigins: new Map([["p1", four[3].origin]]),
    });
    expect([...recent]).toEqual(["p1"]);
    const expired = fleetRecentPersistedIds({
      records,
      nowUnixMs: persistedAt + FLEET_PERSISTED_HOLD_MS,
      approvedOrigins: new Map([["p1", four[3].origin]]),
    });
    expect(expired.has("p1")).toBe(false);
    const moved = fleetRecentPersistedIds({
      records,
      nowUnixMs: persistedAt + 1_000,
      approvedOrigins: new Map([["p1", "https://other.fleet.test:9443"]]),
    });
    expect(moved.has("p1")).toBe(false);

    const probed: string[] = [];
    const restart = await divideFleetHosts({
      targets: [four[3]],
      savedEnvironmentIds: new Set(["p1"]),
      connectedEnvironmentIds: new Set(),
      savedOrigins: new Map([["p1", four[3].origin]]),
      connectionPhases: new Map([["p1", "error"]]),
      grantLedger: {
        activeAttemptIds: new Set(),
        persistedEnvironmentIds: recent,
        failedAtUnixMs: new Map(),
        failureSignInGeneration: new Map(),
        nowUnixMs: persistedAt + 60_000,
        signInGeneration: 1,
      },
      probe: async (origin) => {
        probed.push(origin);
        return true;
      },
    });
    expect(restart.keep).toEqual(["p1"]);
    expect(restart.attach).toEqual([]);
    expect(probed).toEqual([]);

    const afterHold = await divideFleetHosts({
      targets: [four[3]],
      savedEnvironmentIds: new Set(["p1"]),
      connectedEnvironmentIds: new Set(),
      savedOrigins: new Map([["p1", four[3].origin]]),
      connectionPhases: new Map([["p1", "error"]]),
      grantLedger: {
        activeAttemptIds: new Set(),
        persistedEnvironmentIds: expired,
        failedAtUnixMs: new Map(),
        failureSignInGeneration: new Map(),
        nowUnixMs: persistedAt + FLEET_PERSISTED_HOLD_MS,
        signInGeneration: 1,
      },
      probe: async () => true,
    });
    expect(afterHold.attach).toEqual([four[3]]);

    const stale = await divideFleetHosts({
      targets: [four[3]],
      savedEnvironmentIds: new Set(["p1"]),
      connectedEnvironmentIds: new Set(["p1"]),
      savedOrigins: new Map([["p1", "https://old.fleet.test:9443"]]),
      grantLedger: {
        activeAttemptIds: new Set(),
        persistedEnvironmentIds: new Set(["p1"]),
        failedAtUnixMs: new Map(),
        failureSignInGeneration: new Map(),
        nowUnixMs: persistedAt + 1_000,
        signInGeneration: 1,
      },
      probe: async () => true,
    });
    expect(stale.attach).toEqual([four[3]]);
  });

  it("drops a cancelled attempt without a failure and allows the next pass to attach", async () => {
    const claimed = fleetClaimGrantAttempt({ active: new Map(), environmentId: "p1", run: 7 });
    const books = { ...emptyBooks(), active: claimed.active };
    const released = fleetReleaseGrantRun(books, 7);
    expect(released.active.size).toBe(0);
    expect(released.persisted).toEqual([]);
    expect(released.failedAtUnixMs.size).toBe(0);
    const cancelled = fleetApplyGrantOutcome({
      books,
      environmentId: "p1",
      run: 7,
      outcome: "cancelled",
      origin: four[3].origin,
      nowUnixMs: 1,
      signInGeneration: 1,
    });
    expect(cancelled.active.has("p1")).toBe(false);
    expect(cancelled.failedAtUnixMs.has("p1")).toBe(false);
    expect(cancelled.persisted).toEqual([]);
    const next = await divideFleetHosts({
      targets: [four[3]],
      savedEnvironmentIds: new Set(),
      connectedEnvironmentIds: new Set(),
      savedOrigins: new Map(),
      grantLedger: ledgerFrom(cancelled, { nowUnixMs: 2, signInGeneration: 1 }),
      probe: async () => true,
    });
    expect(next.attach).toEqual([four[3]]);
  });

  it("checks allowWrite again immediately before the pair write", async () => {
    let wrote = false;
    const blocked = await fleetPersistPairing({
      allowWrite: () => false,
      signedIn: true,
      write: async () => {
        wrote = true;
        return true;
      },
    });
    expect(blocked).toBe("cancelled");
    expect(wrote).toBe(false);

    let reads = 0;
    const flipped = await fleetPersistPairing({
      allowWrite: () => {
        reads += 1;
        return reads === 1;
      },
      signedIn: true,
      write: async () => true,
    });
    expect(flipped).toBe("cancelled");

    const saved = await fleetPersistPairing({
      allowWrite: () => true,
      signedIn: true,
      write: async () => true,
    });
    expect(saved).toBe("persisted");
  });

  it("advances the sign-in generation only when sign-in is noted", () => {
    const before = fleetSignInGeneration();
    noteFleetSignIn();
    expect(fleetSignInGeneration()).toBe(before + 1);
    expect(fleetSignInGeneration()).toBe(before + 1);
  });
});

it("finds one target list inside a feed payload", () => {
  const document = JSON.stringify([
    { environmentId: "one", origin: "https://one.fleet.test:9443" },
  ]);
  expect(fleetTargetDocumentFromText(`noise ${document} tail`)).toBe(document);
  expect(fleetTargetDocumentFromText("no list here")).toBeNull();
  expect(fleetTargetDocumentFromText(`${document}${document}`)).toBeNull();
});
