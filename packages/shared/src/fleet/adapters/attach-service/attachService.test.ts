import { expect, it } from "vite-plus/test";

import { divideFleetHosts } from "../../../fleetAttach.ts";
import {
  attachMissingHostsViaService,
  attachServiceUrl,
  pairingCodeFromAttach,
  parseAttachServiceConfig,
  probeAttachService,
  type AttachServiceConfig,
} from "./attachService.ts";

const config: AttachServiceConfig = {
  port: "9444",
  path: "/v1/fleet/attach",
  originPort: "9443",
  hostnameSuffix: ".fleet.test",
};
const origin = "https://alpha.fleet.test:9443";

it("reads only a complete service location from the installation", () => {
  expect(parseAttachServiceConfig(config)).toEqual(config);
  expect(parseAttachServiceConfig({ port: "9444", path: "/attach" })).toEqual({
    port: "9444",
    path: "/attach",
  });
  // The installation's bootstrap writes the port as a number beside its own settings.
  expect(
    parseAttachServiceConfig({
      label: "Robo fleet",
      localPort: 3775,
      path: "/v1/fleet/attach",
      port: 8446,
    }),
  ).toEqual({ port: "8446", path: "/v1/fleet/attach" });
  for (const value of [
    null,
    { port: 9444.5, path: "/attach" },
    [],
    { path: "/attach" },
    { port: "0", path: "/attach" },
    { port: "70000", path: "/attach" },
    { port: "9444", path: "attach" },
    { port: "9444", path: "//other.example/attach" },
    { port: "9444", path: "/attach?token=x" },
    { port: "9444", path: "/attach", hostnameSuffix: "fleet.test" },
    { port: "9444", path: "/attach", token: "secret" },
  ]) {
    expect(parseAttachServiceConfig(value)).toBeNull();
  }
});

it("rewrites only an origin the installation allows onto the attach service", () => {
  expect(attachServiceUrl(origin, config)).toBe("https://alpha.fleet.test:9444/v1/fleet/attach");
  expect(attachServiceUrl(`${origin}/extra`, config)).toBeNull();
  expect(attachServiceUrl("https://example.com:9443", config)).toBeNull();
  expect(attachServiceUrl("http://alpha.fleet.test:9443", config)).toBeNull();
  expect(attachServiceUrl("https://alpha.fleet.test:8443", config)).toBeNull();
  expect(attachServiceUrl("https://alpha.example", { port: "9444", path: "/attach" })).toBe(
    "https://alpha.example:9444/attach",
  );
  expect(attachServiceUrl("https://alpha.fleet.test", { ...config, originPort: "443" })).toBe(
    "https://alpha.fleet.test:9444/v1/fleet/attach",
  );
});

it("reads a pairing code only from the same origin", () => {
  const code = "pairing-code-value";
  expect(
    pairingCodeFromAttach(origin, { origin, pairingUrl: `${origin}/pair#token=${code}` }),
  ).toBe(code);
  expect(
    pairingCodeFromAttach(origin, {
      origin: "https://other.fleet.test:9443",
      pairingUrl: `${origin}/pair#token=${code}`,
    }),
  ).toBeNull();
  expect(
    pairingCodeFromAttach(origin, { origin, pairingUrl: `${origin}/pair#token=short` }),
  ).toBeNull();
});

it("pairs only the host the service echoed", async () => {
  const calls: string[] = [];
  const result = await attachMissingHostsViaService({
    config,
    accessToken: "a".repeat(20),
    targets: [
      { environmentId: "saved", origin: "https://beta.fleet.test:9443" },
      { environmentId: "alpha", origin },
    ],
    savedEnvironmentIds: new Set(["saved"]),
    fetchImpl: async () =>
      new Response(
        JSON.stringify({ origin, pairingUrl: `${origin}/pair#token=${"c".repeat(12)}` }),
        { status: 200 },
      ),
    pair: async (pairingUrl) => {
      calls.push(pairingUrl);
      return true;
    },
  });
  expect(result).toEqual({ paired: 1, pending: 0 });
  expect(calls).toEqual([`${origin}/pair#token=${"c".repeat(12)}`]);
});

const four = [
  { environmentId: "alpha", origin: "https://alpha.fleet.test:9443" },
  { environmentId: "beta", origin: "https://beta.fleet.test:9443" },
  { environmentId: "gamma", origin: "https://gamma.fleet.test:9443" },
  { environmentId: "delta", origin: "https://delta.fleet.test:9443" },
] as const;

/** A service per reachable host: 401 without a bearer, 403 for a non-owner, a fresh code otherwise. */
function fakeServices(reachable: ReadonlySet<string>, owner: string) {
  const mints = new Map<string, number>();
  const fetchImpl: typeof fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    const host = four.find((target) => new URL(target.origin).hostname === url.hostname);
    if (host === undefined || !reachable.has(host.environmentId)) throw new TypeError("offline");
    if (url.port !== config.port || url.pathname !== config.path) {
      return new Response("not found", { status: 404 });
    }
    const authorization = new Headers(init?.headers).get("authorization");
    if (authorization === null) return new Response("unauthorized", { status: 401 });
    if (authorization !== `Bearer ${owner}`) return new Response("forbidden", { status: 403 });
    const next = (mints.get(host.environmentId) ?? 0) + 1;
    mints.set(host.environmentId, next);
    const code = `code-${host.environmentId}-${next}`.padEnd(12, "x");
    return Response.json({ origin: host.origin, pairingUrl: `${host.origin}/pair#token=${code}` });
  };
  return { fetchImpl, mints };
}

it("keeps a live pair, repairs a disconnected one, and does not mint for an offline host", async () => {
  const operator = "a".repeat(40);
  const viewer = "v".repeat(40);
  const { fetchImpl, mints } = fakeServices(new Set(["alpha", "beta", "gamma"]), operator);
  const probe = (target: string) => probeAttachService(target, config, fetchImpl);

  const cold = await divideFleetHosts({
    targets: four,
    savedEnvironmentIds: new Set(),
    connectedEnvironmentIds: new Set(),
    savedOrigins: new Map(),
    probe,
  });
  expect(cold.keep).toEqual([]);
  expect(cold.attach.map((host) => host.environmentId)).toEqual(["alpha", "beta", "gamma"]);
  expect(cold.offline).toEqual([{ environmentId: "delta", label: "delta" }]);

  const denied = await attachMissingHostsViaService({
    config,
    accessToken: viewer,
    targets: [four[0]],
    savedEnvironmentIds: new Set(),
    fetchImpl,
    pair: async () => true,
  });
  expect(denied).toEqual({ paired: 0, pending: 1 });
  expect(mints.size).toBe(0);

  const paired: string[] = [];
  const first = await attachMissingHostsViaService({
    config,
    accessToken: operator,
    targets: cold.attach,
    savedEnvironmentIds: new Set(),
    fetchImpl,
    pair: async (_pairingUrl, environmentId) => {
      paired.push(environmentId);
      return true;
    },
  });
  expect(first).toEqual({ paired: 3, pending: 0 });
  expect(paired).toEqual(["alpha", "beta", "gamma"]);

  const up = four.filter((host) => host.environmentId !== "delta");
  const savedOrigins = new Map(up.map((host) => [host.environmentId, host.origin]));
  const again = await divideFleetHosts({
    targets: four,
    savedEnvironmentIds: new Set(["alpha", "beta", "gamma"]),
    connectedEnvironmentIds: new Set(["alpha", "beta", "gamma"]),
    savedOrigins,
    probe,
  });
  expect(again.keep).toEqual(["alpha", "beta", "gamma"]);
  expect(again.attach).toEqual([]);
  expect(again.offline).toEqual([{ environmentId: "delta", label: "delta" }]);

  const repair = await divideFleetHosts({
    targets: four,
    savedEnvironmentIds: new Set(["alpha", "beta", "gamma"]),
    connectedEnvironmentIds: new Set(["alpha", "gamma"]),
    savedOrigins,
    probe,
  });
  expect(repair.keep).toEqual(["alpha", "gamma"]);
  expect(repair.attach.map((host) => host.environmentId)).toEqual(["beta"]);
  const repaired = await attachMissingHostsViaService({
    config,
    accessToken: operator,
    targets: repair.attach,
    savedEnvironmentIds: new Set(),
    fetchImpl,
    pair: async () => true,
  });
  expect(repaired).toEqual({ paired: 1, pending: 0 });
  expect([...mints]).toEqual([
    ["alpha", 1],
    ["beta", 2],
    ["gamma", 1],
  ]);
});
