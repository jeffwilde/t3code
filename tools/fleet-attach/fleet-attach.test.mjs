import assert from "node:assert/strict";
import { mkdtemp, writeFile, chmod, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import {
  assertPublicOrigin,
  createAttachApp,
  listenAttach,
  readAllowFile,
} from "./fleet-attach.mjs";

const origin = "https://macked.bee-lime.ts.net:8445";
const subject = "robo:abcdefghijklmnop";

function app(pair) {
  const logs = [];
  return {
    logs,
    handler: createAttachApp({
      origin,
      now: () => 1_000,
      log: (status) => logs.push(status),
      allowedSubjects: async () => new Set([subject]),
      verify: async (token) => {
        if (token !== "a".repeat(40)) throw new Error("no");
        return { subject };
      },
      pair,
    }),
  };
}

async function post(port, token, body = "") {
  const response = await fetch(`http://127.0.0.1:${port}/v1/fleet/attach`, {
    method: "POST",
    headers: token ? { authorization: `Bearer ${token}` } : {},
    body,
  });
  return { status: response.status, body: await response.json() };
}

test("rejects a bad token and mints one code for the allowed subject", async () => {
  let calls = 0;
  const { handler, logs } = app(async () => {
    calls += 1;
    return "pairing-code-1";
  });
  const server = await listenAttach(handler, 0);
  const port = server.address().port;
  try {
    const denied = await post(port, "not-a-real-token-value");
    assert.equal(denied.status, 401);
    assert.equal(calls, 0);
    const issued = await post(port, "a".repeat(40));
    assert.equal(issued.status, 200);
    assert.equal(issued.body.origin, origin);
    assert.equal(issued.body.pairingUrl, `${origin}/pair#token=pairing-code-1`);
    assert.equal(calls, 1);
    assert.deepEqual(logs, [401, 200]);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test("mints for a Robo login the issuer marks as fleet owner", async () => {
  const google = "google:" + "cd".repeat(32);
  let calls = 0;
  const handler = createAttachApp({
    origin,
    now: () => 1_000,
    log: () => {},
    allowedSubjects: async () => new Set([subject]),
    verify: async () => ({ subject: google, fleetOwner: true }),
    pair: async () => {
      calls += 1;
      return "pairing-code-owner";
    },
  });
  const server = await listenAttach(handler, 0);
  try {
    const issued = await post(server.address().port, "c".repeat(40));
    assert.equal(issued.status, 200);
    assert.equal(issued.body.origin, origin);
    assert.equal(issued.body.pairingUrl, `${origin}/pair#token=pairing-code-owner`);
    assert.equal(calls, 1);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test("does not mint for a subject outside the allow file", async () => {
  const logs = [];
  const handler = createAttachApp({
    origin,
    now: () => 1_000,
    log: (status) => logs.push(status),
    allowedSubjects: async () => new Set(["google:" + "ab".repeat(32)]),
    verify: async () => ({ subject }),
    pair: async () => {
      throw new Error("should not pair");
    },
  });
  const server = await listenAttach(handler, 0);
  try {
    const denied = await post(server.address().port, "b".repeat(40));
    assert.equal(denied.status, 401);
    assert.deepEqual(denied.body, { error: "unauthorized" });
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test("allow file must be owner-only and contain real subjects", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "fleet-allow-"));
  const file = path.join(directory, "allow");
  try {
    await writeFile(file, `${subject}\n`, { mode: 0o644 });
    await chmod(file, 0o644);
    await assert.rejects(readAllowFile(file), /allow_mode/);
    await chmod(file, 0o600);
    assert.deepEqual([...(await readAllowFile(file))], [subject]);
    await writeFile(file, "root\n", { mode: 0o600 });
    await assert.rejects(readAllowFile(file), /allow_subject/);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("public origin is the tailnet https port", () => {
  assert.equal(assertPublicOrigin(origin), origin);
  assert.throws(() => assertPublicOrigin("http://127.0.0.1:3773"), /public_origin/);
  assert.throws(() => assertPublicOrigin("https://macked.bee-lime.ts.net:8446"), /public_origin/);
});
