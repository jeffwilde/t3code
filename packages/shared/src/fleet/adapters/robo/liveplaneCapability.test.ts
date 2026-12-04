import { beforeEach, expect, it, vi } from "vite-plus/test";

import { forgetRoboLiveplaneCapability, roboLiveplaneCapability } from "./liveplaneCapability.ts";

const ISSUER = "https://auth-test.robo.ai";
const TOKEN = "robo-access-token-0123456789";
const CAPABILITY = "eyJmb3JtYXQiOiJsaXZlcGxhbmUtY2FwYWJpbGl0eS12MSJ9";
const NOW = 1_800_000_000_000;

function issuer(answer: () => Response | Promise<Response>) {
  const calls: { url: string; method: string | undefined; authorization: string | null }[] = [];
  const impl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({
      url: String(input),
      method: init?.method,
      authorization: new Headers(init?.headers).get("authorization"),
    });
    return answer();
  });
  return { fetchImpl: impl as unknown as typeof fetch, calls };
}

beforeEach(() => forgetRoboLiveplaneCapability());

it("trades the Robo token at the issuer and reuses the capability until it nears expiry", async () => {
  const net = issuer(() =>
    Response.json({ capability: CAPABILITY, expiresAtUnixMs: NOW + 15 * 60_000 }),
  );
  const ask = (nowUnixMs: number, accessToken = TOKEN) =>
    roboLiveplaneCapability({ issuer: ISSUER, accessToken, fetchImpl: net.fetchImpl, nowUnixMs });
  expect(await ask(NOW)).toBe(CAPABILITY);
  expect(net.calls).toEqual([
    { url: `${ISSUER}/v1/liveplane/capability`, method: "POST", authorization: `Bearer ${TOKEN}` },
  ]);
  expect(await ask(NOW + 10 * 60_000)).toBe(CAPABILITY);
  expect(net.calls).toHaveLength(1);
  // Within a minute of expiry, or for another token, it asks again.
  await ask(NOW + 14 * 60_000 + 1);
  expect(net.calls).toHaveLength(2);
  await ask(NOW + 14 * 60_000 + 1, `${TOKEN}-next`);
  expect(net.calls).toHaveLength(3);
});

it.each([
  ["a refusal", () => Response.json({ error: "no" }, { status: 403 })],
  ["a network failure", () => Promise.reject(new TypeError("offline"))],
  ["not JSON", () => new Response("<html>")],
  ["no capability", () => Response.json({ expiresAtUnixMs: NOW + 900_000 })],
  [
    "whitespace",
    () => Response.json({ capability: `${CAPABILITY} x`, expiresAtUnixMs: NOW + 900_000 }),
  ],
  ["an expired answer", () => Response.json({ capability: CAPABILITY, expiresAtUnixMs: NOW })],
])("returns null for %s and caches nothing", async (_name, answer) => {
  const net = issuer(answer);
  const ask = () =>
    roboLiveplaneCapability({
      issuer: ISSUER,
      accessToken: TOKEN,
      fetchImpl: net.fetchImpl,
      nowUnixMs: NOW,
    });
  expect(await ask()).toBeNull();
  expect(await ask()).toBeNull();
  expect(net.calls).toHaveLength(2);
});
