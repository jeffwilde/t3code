// Prove one host's attach grant against the existing server.
// Prints statuses and counts only. Tokens and pairing codes stay in memory.
import { chmod, mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { randomBytes } from "node:crypto";
import path from "node:path";
import { verifyRoboIdentity } from "../../packages/client-runtime/src/fleet/verifyRobo.mjs";

const host = process.argv[2];
if (!/^(mack|macked|apex|p1)$/.test(host ?? "")) {
  console.error("usage: prove-attach.mjs HOST");
  process.exit(2);
}
const origin = `https://${host}.bee-lime.ts.net:8445`;
const attachUrl = `https://${host}.bee-lime.ts.net:8446/v1/fleet/attach`;
const roboDir = "/Users/jeffwilde/.local/share/t3code-fleet/app-home/userdata/fleet-robo";

async function put(name, value) {
  await mkdir(roboDir, { recursive: true, mode: 0o700 });
  const destination = path.join(roboDir, name);
  const temporary = path.join(roboDir, `${randomBytes(8).toString("hex")}.tmp`);
  await writeFile(temporary, value, { mode: 0o600 });
  await rename(temporary, destination);
  await chmod(destination, 0o600);
}

async function refreshAccess() {
  const refresh = await readFile(path.join(roboDir, "fleet-robo-refresh"), "utf8");
  const response = await fetch("https://auth.robo.ai/token", {
    method: "POST",
    redirect: "error",
    headers: {
      "content-type": "application/x-www-form-urlencoded",
      "user-agent": "t3-fleet-attach",
    },
    body: new URLSearchParams({
      grant_type: "refresh_token",
      client_id: "t3-desktop",
      refresh_token: refresh,
      resource: "https://t3.robo.ai",
    }),
  });
  if (response.status === 400 || response.status === 401) {
    console.log("refresh=rejected");
    process.exit(3);
  }
  if (!response.ok) {
    console.log(`refresh_http=${response.status}`);
    process.exit(3);
  }
  const body = await response.json();
  const access = body?.resource_tokens?.["https://t3.robo.ai"];
  const nextRefresh = body?.refresh_token;
  if (typeof nextRefresh !== "string" || typeof access !== "string") {
    console.log("refresh=incomplete");
    process.exit(3);
  }
  await put("fleet-robo-refresh", nextRefresh);
  const identity = await verifyRoboIdentity({
    token: access,
    issuer: "https://auth.robo.ai",
    audience: "https://t3.robo.ai",
    fetchJwks: async (url) => {
      if (url !== "https://auth.robo.ai/jwks.json") throw new Error("jwks");
      return fetch(url);
    },
  });
  await put("fleet-robo-access", access);
  await put(
    "fleet-robo-identity",
    JSON.stringify({
      v: 1,
      subject: identity.subject,
      audience: identity.audience,
      expiresAtMs: identity.expiresAtMs,
    }),
  );
  return access;
}

function countShape(value, key) {
  if (Array.isArray(value)) return value.length;
  if (value && typeof value === "object" && Array.isArray(value[key])) return value[key].length;
  return null;
}

const access = await refreshAccess();
const descriptor = await fetch(`${origin}/.well-known/t3/environment`, { redirect: "error" });
const described = await descriptor.json();
const targets = JSON.parse(
  await readFile("/Users/jeffwilde/.local/share/t3code-fleet/fleet-targets.json", "utf8"),
);
const expected = targets.find((item) => item.origin === origin);
const environmentMatches =
  descriptor.ok &&
  expected !== undefined &&
  described.environmentId === expected.environmentId &&
  described.serverVersion === "0.1.12";

const attached = await fetch(attachUrl, {
  method: "POST",
  redirect: "error",
  headers: { authorization: `Bearer ${access}` },
});
const attachBody = attached.ok ? await attached.json() : null;
const pairingUrl = attachBody?.pairingUrl;
let pairingHostMatches = false;
let code = "";
if (typeof pairingUrl === "string") {
  const url = new URL(pairingUrl);
  pairingHostMatches = url.origin === origin && url.pathname === "/pair" && url.hash.startsWith("#token=");
  code = decodeURIComponent(url.hash.slice("#token=".length));
}

let exchangeStatus = "skipped";
let projectCount = null;
let sessionStatus = "skipped";
if (pairingHostMatches && code.length >= 8) {
  const exchanged = await fetch(`${origin}/oauth/token`, {
    method: "POST",
    redirect: "error",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:token-exchange",
      subject_token: code,
      subject_token_type: "urn:t3:params:oauth:token-type:environment-bootstrap",
      requested_token_type: "urn:ietf:params:oauth:token-type:access_token",
      scope: "orchestration:read",
    }),
  });
  exchangeStatus = String(exchanged.status);
  if (exchanged.ok) {
    const tokenBody = await exchanged.json();
    const serverAccess = tokenBody?.access_token;
    if (typeof serverAccess === "string" && serverAccess.length > 10) {
      const projects = await fetch(`${origin}/api/projects`, {
        redirect: "error",
        headers: { authorization: `Bearer ${serverAccess}` },
      });
      sessionStatus = String(projects.status);
      if (projects.ok) {
        projectCount = countShape(await projects.json(), "projects");
      } else {
        await projects.arrayBuffer();
      }
    }
  } else {
    await exchanged.arrayBuffer();
  }
}

console.log(
  [
    `host=${host}`,
    `environment_http=${descriptor.status}`,
    `environment_matches=${environmentMatches}`,
    `attach_http=${attached.status}`,
    `pairing_origin_matches=${pairingHostMatches}`,
    `exchange_http=${exchangeStatus}`,
    `projects_http=${sessionStatus}`,
    `project_count=${projectCount ?? "unread"}`,
  ].join("\n"),
);
await unlink("/tmp/t3-prove-body.json").catch(() => {});
