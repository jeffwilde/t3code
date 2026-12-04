import type { FleetGrantBooks } from "@t3tools/shared/fleetAttach";
import { forgetRoboLiveplaneCapability } from "@t3tools/shared/fleet/adapters/robo/liveplane-capability";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { runFleetAttachPass, type FleetClientHosts } from "./fleetAttachPass";
import type { FleetDirectory } from "./fleetBootstrap";

const TOKEN = "owner-access-token-0123456789";
const ISSUER = "https://auth.example";
const CAPABILITY = "liveplane-feed-capability-0123456789";
const A = { environmentId: "env-a", origin: "https://a.example:8445" };
const B = { environmentId: "env-b", origin: "https://b.example:8445" };
const PINNED = { environmentId: "env-p", origin: "https://p.example:8445" };

const directory: FleetDirectory = {
  ref: {
    audience: "https://directory.example",
    exactKeys: ["fleet.v1"],
    governingAuthorityId: "owner",
    liveplaneId: "home",
    stateSetId: "fleet",
  },
  pinnedJson: JSON.stringify([PINNED]),
};
const attachService = { port: "8446", path: "/v1/fleet/attach" };

interface FakeNetwork {
  /** The issuer refuses to trade the owner's token for a feed capability. */
  readonly issuerRefuses?: boolean;
  /** Targets the directory publishes, or "down" for a transport failure. */
  readonly feed: readonly { environmentId: string; origin: string }[] | "down";
  /** Hostnames whose attach service does not answer. */
  readonly offline?: readonly string[];
  /** Hostnames whose attach service refuses the owner. */
  readonly refuse?: readonly string[];
}

function fakeFetch(network: FakeNetwork) {
  const calls: { url: string; authorization: string | null }[] = [];
  const impl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    const headers = new Headers(init?.headers);
    calls.push({ url: url.toString(), authorization: headers.get("authorization") });
    if (url.origin === ISSUER) {
      if (network.issuerRefuses || headers.get("authorization") !== `Bearer ${TOKEN}`) {
        return Response.json({ error: "no" }, { status: 403 });
      }
      return Response.json({ capability: CAPABILITY, expiresAtUnixMs: 1_000_000 + 900_000 });
    }
    if (url.origin === "https://directory.example") {
      if (network.feed === "down") throw new TypeError("network down");
      if (headers.get("authorization") !== `Bearer ${CAPABILITY}`) {
        return new Response(null, { status: 403 });
      }
      return new Response(JSON.stringify({ key: "fleet.v1", value: network.feed }));
    }
    if (network.offline?.includes(url.hostname)) throw new TypeError("connection refused");
    // The probe: an anonymous request is refused while the service is up.
    if (headers.get("authorization") === null) return new Response(null, { status: 401 });
    if (network.refuse?.includes(url.hostname)) return new Response(null, { status: 403 });
    const origin = `https://${url.hostname}:8445`;
    return Response.json({ origin, pairingUrl: `${origin}/pair#token=one-time-code` });
  });
  return { impl: impl as unknown as typeof fetch, calls };
}

function emptyBooks(): { current: FleetGrantBooks } {
  return {
    current: {
      active: new Map(),
      persisted: [],
      failedAtUnixMs: new Map(),
      failureSignInGeneration: new Map(),
    },
  };
}

function clientHosts(connected: readonly { environmentId: string; origin: string }[] = []) {
  const ids = new Set(connected.map((host) => host.environmentId));
  return {
    saved: ids,
    connected: ids,
    origins: new Map(connected.map((host) => [host.environmentId, host.origin])),
    labels: new Map(connected.map((host) => [host.environmentId, `${host.environmentId} label`])),
    phases: new Map(connected.map((host) => [host.environmentId, "connected"])),
    sessionSettled: (environmentId: string) => ids.has(environmentId),
  } satisfies FleetClientHosts;
}

function pass(
  network: FakeNetwork,
  hosts: FleetClientHosts = clientHosts(),
  fleetDirectory: FleetDirectory = directory,
) {
  const fetch = fakeFetch(network);
  const pair = vi.fn(async (_url: string, _environmentId: string) => true as const);
  const books = emptyBooks();
  const onTargets = vi.fn();
  const result = runFleetAttachPass({
    directory: fleetDirectory,
    attachService,
    token: TOKEN,
    issuer: ISSUER,
    hosts,
    settling: new Set(),
    books,
    run: 1,
    signInGeneration: 0,
    fetchImpl: fetch.impl,
    nowUnixMs: () => 1_000_000,
    pair,
    onTargets,
  });
  return { result, fetch, pair, books, onTargets };
}

describe("runFleetAttachPass", () => {
  beforeEach(() => forgetRoboLiveplaneCapability());

  it("attaches every directory host that is not already a live pair", async () => {
    const { result, pair, fetch } = pass({ feed: [A, B] }, clientHosts([A]));
    const { report, done } = await result;
    expect(report.source).toBe("feed");
    expect(report.hosts).toEqual([
      { ...A, label: "env-a label", state: "connected" },
      { ...B, label: "b", state: "waiting" },
    ]);
    expect(done).toBe(false);
    expect(pair).toHaveBeenCalledExactlyOnceWith(
      "https://b.example:8445/pair#token=one-time-code",
      "env-b",
    );
    // The owner token goes only in the Authorization header, to Robo and the attach service; the
    // directory gets the feed capability Robo traded it for.
    const authorized = fetch.calls.filter((call) => call.authorization !== null);
    expect(authorized.map((call) => [call.url, call.authorization])).toEqual([
      [`${ISSUER}/v1/liveplane/capability`, `Bearer ${TOKEN}`],
      ["https://directory.example/liveplane.feed.v1.FeedService/Subscribe", `Bearer ${CAPABILITY}`],
      ["https://b.example:8446/v1/fleet/attach", `Bearer ${TOKEN}`],
    ]);
    expect(fetch.calls.some((call) => call.url.includes(TOKEN))).toBe(false);
  });

  it("uses the directory, not the pin, when the directory answers", async () => {
    const { result, onTargets } = pass({ feed: [A] });
    const { report } = await result;
    expect(report.hosts.map((host) => host.environmentId)).toEqual(["env-a"]);
    expect(onTargets).toHaveBeenCalledWith([A], "feed");
  });

  it("falls back to the pinned members when Robo will not issue a feed capability", async () => {
    const { result, fetch } = pass({ feed: [A], issuerRefuses: true });
    const { report } = await result;
    expect(report.source).toBe("pin");
    expect(fetch.calls.some((call) => call.url.startsWith("https://directory.example"))).toBe(
      false,
    );
  });

  it("falls back to the pinned members only when the directory cannot be read", async () => {
    const { result, pair, onTargets } = pass({ feed: "down" });
    const { report } = await result;
    expect(report.source).toBe("pin");
    expect(report.hosts.map((host) => host.environmentId)).toEqual(["env-p"]);
    expect(pair).toHaveBeenCalledWith(expect.any(String), "env-p");
    expect(onTargets).toHaveBeenCalledWith([PINNED], "pin");
  });

  it("names an unreachable host as offline and does not ask it for a pairing", async () => {
    const { result, pair } = pass({ feed: [A, B], offline: ["a.example"] });
    const { report } = await result;
    expect(report.hosts.map((host) => [host.environmentId, host.state])).toEqual([
      ["env-a", "offline"],
      ["env-b", "waiting"],
    ]);
    expect(pair).toHaveBeenCalledExactlyOnceWith(expect.any(String), "env-b");
  });

  it("records a refused grant as failed so the next pass waits before asking again", async () => {
    const { result, books, pair } = pass({ feed: [A], refuse: ["a.example"] });
    const { report } = await result;
    expect(report.hosts[0]?.state).toBe("failed");
    expect(pair).not.toHaveBeenCalled();
    expect(books.current.failedAtUnixMs.get("env-a")).toBe(1_000_000);
    expect(books.current.active.size).toBe(0);
  });

  it("is done when every directory host is connected", async () => {
    const { result, pair } = pass({ feed: [A, B] }, clientHosts([A, B]));
    const { report, done } = await result;
    expect(done).toBe(true);
    expect(report.phase).toBe("done");
    expect(pair).not.toHaveBeenCalled();
  });

  it("fails the pass when neither the directory nor the pin names a host", async () => {
    const { result, pair } = pass({ feed: "down" }, clientHosts(), {
      ...directory,
      pinnedJson: "[]",
    });
    const { report, done } = await result;
    expect(report).toEqual({ phase: "failed", source: "pin", hosts: [] });
    expect(done).toBe(false);
    expect(pair).not.toHaveBeenCalled();
  });
});
