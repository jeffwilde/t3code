import { afterEach, expect, it, vi } from "vite-plus/test";
import { parseFleetTargets } from "./fleetTopology.ts";

afterEach(() => {
  vi.resetModules();
});

it("rejects malformed, duplicate, secret-bearing, and noncanonical policies", () => {
  for (const value of [
    "bad",
    JSON.stringify([{ environmentId: "one", origin: "http://host" }]),
    JSON.stringify([{ environmentId: "one", origin: "https://host", token: "secret" }]),
    JSON.stringify([{ environmentId: "one", origin: "https://host/path" }]),
    JSON.stringify([
      { environmentId: "one", origin: "https://host" },
      { environmentId: "other", origin: "https://host" },
    ]),
  ])
    expect(parseFleetTargets(value)).toBeNull();
});

it("permits nothing until the installation pins or a directory supplies members", async () => {
  vi.resetModules();
  const policy = await import("./fleetTopology.ts");
  expect(policy.permitsFleetTarget("one", "https://host.example:9443")).toBe(false);
});

it("permits only an exact installation-pinned identity and origin", async () => {
  vi.resetModules();
  const policy = await import("./fleetTopology.ts");
  policy.applyPinnedFleetTargetDocument(
    JSON.stringify([{ environmentId: "one", origin: "https://host.example:9443" }]),
  );
  expect(policy.permitsFleetTarget("one", "https://host.example:9443")).toBe(true);
  expect(policy.permitsFleetTarget("other", "https://host.example:9443")).toBe(false);
  expect(policy.permitsFleetTarget("one", "https://other.example:9443")).toBe(false);
  policy.rememberDiscoveredFleetTargets([
    { environmentId: "fed", origin: "https://fed.example:9443" },
  ]);
  expect(policy.permitsFleetTarget("one", "https://host.example:9443")).toBe(false);
  expect(policy.permitsFleetTarget("fed", "https://fed.example:9443")).toBe(true);
  policy.rememberDiscoveredFleetTargets(null);
  expect(policy.permitsFleetTarget("fed", "https://fed.example:9443")).toBe(false);
  policy.rememberDiscoveredFleetTargets(undefined);
  expect(policy.permitsFleetTarget("one", "https://host.example:9443")).toBe(true);
  policy.applyDiscoveredFleetTargetDocument(null);
  expect(policy.permitsFleetTarget("one", "https://host.example:9443")).toBe(true);
  policy.applyDiscoveredFleetTargetDocument("[]");
  expect(policy.permitsFleetTarget("one", "https://host.example:9443")).toBe(false);
  policy.applyDiscoveredFleetTargetDocument("not-json");
  expect(policy.permitsFleetTarget("fed", "https://fed.example:9443")).toBe(false);
  policy.applyDiscoveredFleetTargetDocument(
    JSON.stringify([{ environmentId: "cache", origin: "https://cache.example:9443" }]),
  );
  expect(policy.permitsFleetTarget("cache", "https://cache.example:9443")).toBe(true);
  expect(policy.permitsFleetTarget("one", "https://host.example:9443")).toBe(false);
  policy.rememberDiscoveredFleetTargets(undefined);
  policy.applyPinnedFleetTargetDocument("not-json");
  expect(policy.permitsFleetTarget("one", "https://host.example:9443")).toBe(false);
  policy.applyPinnedFleetTargetDocument(null);
  expect(policy.permitsFleetTarget("one", "https://host.example:9443")).toBe(false);
});
