// Localhost grant for the existing T3 server.
// It does not copy the database and it does not start a second server.
// A verified Robo token for an allowed subject asks the running `t3 pair`
// command for one short-lived code. Codes and tokens are never logged.
import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { readFile, stat } from "node:fs/promises";
import { pathToFileURL } from "node:url";

const SUBJECT = /^(?:google:[a-f0-9]{64}|robo:[A-Za-z0-9_-]{16,64})$/;
const ORIGIN = /^https:\/\/[a-z0-9-]+\.bee-lime\.ts\.net:8445$/;

export function assertPublicOrigin(origin) {
  if (typeof origin !== "string" || !ORIGIN.test(origin)) {
    throw new Error("public_origin");
  }
  return origin;
}

export async function readAllowFile(file, uid = typeof process.getuid === "function" ? process.getuid() : undefined) {
  const info = await stat(file);
  if (!info.isFile() || (info.mode & 0o077) !== 0) throw new Error("allow_mode");
  if (uid !== undefined && info.uid !== uid) throw new Error("allow_owner");
  const subjects = new Set();
  for (const line of (await readFile(file, "utf8")).split(/\r?\n/)) {
    if (line.length === 0 || line.startsWith("#")) continue;
    if (!SUBJECT.test(line)) throw new Error("allow_subject");
    subjects.add(line);
  }
  if (subjects.size < 1 || subjects.size > 8) throw new Error("allow_count");
  return subjects;
}

export function pairWithT3({ command, baseDir, home, ttl = "5m", user = "jeffwilde" }) {
  return new Promise((resolve, reject) => {
    const child = spawn(
      command,
      ["pair", "--base-dir", baseDir, "--ttl", ttl, "--label", "Robo fleet", "--log-level", "error"],
      {
        cwd: home,
        env: {
          HOME: home,
          USER: user,
          LOGNAME: user,
          PATH: "/etc/profiles/per-user/jeffwilde/bin:/run/current-system/sw/bin:/usr/bin:/bin",
          LANG: "C",
        },
      },
    );
    let out = "";
    const timer = setTimeout(() => child.kill("SIGTERM"), 20_000);
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      out += chunk;
      if (out.length > 200_000) child.kill("SIGTERM");
    });
    child.stderr.on("data", () => {});
    child.once("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.once("close", () => {
      clearTimeout(timer);
      const line = out.split(/\r?\n/).find((item) => item.startsWith("Token: "));
      const token = line ? line.slice("Token: ".length).trim() : "";
      out = "";
      if (token.length >= 8 && token.length <= 512 && !/\s/.test(token)) resolve(token);
      else reject(new Error("pair_failed"));
    });
  });
}

async function drain(request, limit) {
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > limit) return false;
  }
  return true;
}

export function createAttachApp(options) {
  const hits = new Map();
  let pairing = false;
  return async function app(request, response) {
    const send = (status, body) => {
      if (response.headersSent || response.writableEnded) return;
      options.log?.(status);
      const payload = JSON.stringify(body);
      response.writeHead(status, {
        "content-type": "application/json; charset=utf-8",
        "cache-control": "no-store",
        "content-length": Buffer.byteLength(payload),
      });
      response.end(payload);
    };
    try {
      const url = new URL(request.url ?? "/", "http://127.0.0.1");
      if (request.method !== "POST" || url.pathname !== "/v1/fleet/attach") {
        send(404, { error: "not_found" });
        return;
      }
      const header = request.headers.authorization;
      const token = typeof header === "string" && header.startsWith("Bearer ") ? header.slice(7) : "";
      if (token.length < 20 || token.length > 4096 || /\s/.test(token)) {
        send(401, { error: "unauthorized" });
        return;
      }
      if (!(await drain(request, 1024))) {
        send(413, { error: "too_large" });
        return;
      }
      let identity;
      try {
        identity = await options.verify(token);
      } catch {
        send(401, { error: "unauthorized" });
        return;
      }
      if (!identity || typeof identity.subject !== "string" || !SUBJECT.test(identity.subject)) {
        send(401, { error: "unauthorized" });
        return;
      }
      const allowed = await options.allowedSubjects();
      // The allow file keeps the local key subject. A Robo login is a different
      // subject, and the issuer marks that login with a signed owner grant.
      if (!allowed.has(identity.subject) && identity.fleetOwner !== true) {
        send(401, { error: "unauthorized" });
        return;
      }
      const now = options.now();
      const row = hits.get(identity.subject) ?? { start: now, count: 0 };
      if (now - row.start > 600_000) {
        row.start = now;
        row.count = 0;
      }
      if (row.count >= 8 || pairing) {
        hits.set(identity.subject, row);
        send(429, { error: "rate_limited" });
        return;
      }
      row.count += 1;
      hits.set(identity.subject, row);
      pairing = true;
      let code;
      try {
        code = await options.pair();
      } catch {
        send(503, { error: "pair_failed" });
        return;
      } finally {
        pairing = false;
      }
      if (typeof code !== "string" || code.length < 8 || code.length > 512 || /\s/.test(code)) {
        send(503, { error: "pair_failed" });
        return;
      }
      send(200, {
        origin: options.origin,
        pairingUrl: `${options.origin}/pair#token=${encodeURIComponent(code)}`,
      });
    } catch {
      send(500, { error: "internal" });
    }
  };
}

export function listenAttach(app, port, host = "127.0.0.1") {
  if (host !== "127.0.0.1" && host !== "::1") throw new Error("loopback_only");
  const server = createServer((request, response) => {
    void app(request, response);
  });
  server.requestTimeout = 30_000;
  server.headersTimeout = 10_000;
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, () => {
      server.removeListener("error", reject);
      resolve(server);
    });
  });
}

async function loadVerifier() {
  try {
    return await import(new URL("./verifyRobo.mjs", import.meta.url));
  } catch {
    return import(
      new URL("../../packages/client-runtime/src/fleet/verifyRobo.mjs", import.meta.url)
    );
  }
}

async function main() {
  const origin = assertPublicOrigin(process.env.FLEET_ATTACH_ORIGIN ?? "");
  const allowFile = process.env.FLEET_ATTACH_ALLOW;
  const baseDir = process.env.FLEET_ATTACH_BASE;
  const home = process.env.FLEET_ATTACH_HOME;
  const command = process.env.FLEET_ATTACH_T3;
  const port = Number(process.env.FLEET_ATTACH_PORT ?? "3775");
  if (!allowFile || !baseDir || !home || !command || !Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error("config");
  }
  const { verifyRoboIdentity } = await loadVerifier();
  const app = createAttachApp({
    origin,
    now: Date.now,
    log: (status) => console.error(`attach status=${status}`),
    allowedSubjects: () => readAllowFile(allowFile),
    verify: (token) =>
      verifyRoboIdentity({
        token,
        issuer: "https://auth.robo.ai",
        audience: "https://t3.robo.ai",
        fetchJwks: async (url) => {
          if (url !== "https://auth.robo.ai/jwks.json") throw new Error("jwks");
          return fetch(url);
        },
      }),
    pair: () => pairWithT3({ command, baseDir, home, user: process.env.USER || "jeffwilde" }),
  });
  const server = await listenAttach(app, port);
  const address = server.address();
  const bound = typeof address === "object" && address !== null ? address.port : port;
  console.error(`attach listening=127.0.0.1:${bound}`);
}

const invoked = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (invoked) {
  main().catch((error) => {
    console.error(`attach failed=${error instanceof Error ? error.message : "error"}`);
    process.exit(1);
  });
}
