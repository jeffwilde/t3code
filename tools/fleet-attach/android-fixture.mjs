// Disposable Android fixture. Recreates a scenario home, starts its server and
// Metro, and seeds one project with an existing thread. It does not use
// ~/.t3/userdata, the Nix server, or a live Robo login.
// One credential-free JSON object is written to the status path. Pairing
// credentials are minted later by pair-client.sh and are not printed here.
import { spawn } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const home = path.join(repo, ".t3/android-fixture");
// 8191 and 14101-14103 belong to the device-verification fixture. Stay off them.
const serverPort = process.env.T3_FIXTURE_SERVER_PORT ?? "13994";
const metroPort = process.env.T3_FIXTURE_METRO_PORT ?? "8194";
const deviceHost = "10.0.2.2";
const statusPath =
  process.env.T3_FIXTURE_STATUS ?? "/tmp/robocode-android-fixture.json";
const workspace = path.join(home, "workspaces/fixture");

function redact(text) {
  return text
    .split(/\r?\n/)
    .filter((line) => !/pairingUrl:|Pair URL:|token=|authorization/i.test(line))
    .join("\n")
    .slice(0, 800);
}

function run(command, args, options = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: options.cwd ?? repo,
      env: options.env ?? process.env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
    });
    child.once("error", reject);
    child.once("close", (code) => {
      if (code === 0 || (options.allow ?? [0]).includes(code)) {
        resolve(stdout);
        return;
      }
      reject(new Error(`${command} exited ${code}\n${redact(stderr)}`));
    });
  });
}

async function waitForServer() {
  const origin = `http://127.0.0.1:${serverPort}/.well-known/t3/environment`;
  // start-app waits up to 600 half-seconds for the same listener. Outlast that
  // so a slow boot is not killed while it is still starting.
  for (let attempt = 0; attempt < 720; attempt += 1) {
    try {
      const response = await fetch(origin);
      if (response.ok) return;
    } catch {
      // The scenario server is still booting.
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error("fixture server did not answer");
}

async function seed() {
  await mkdir(workspace, { recursive: true });
  await writeFile(path.join(workspace, "README.md"), "Synthetic fixture project.\n");
  const git = (args) => run("git", args, { cwd: workspace });
  await git(["init", "--quiet", "--initial-branch=main"]);
  await git(["add", "--all"]);
  await git([
    "-c",
    "user.name=Scenario",
    "-c",
    "user.email=scenario@example.invalid",
    "commit",
    "--quiet",
    "--message",
    "Initial commit",
  ]);
  const t3 = (args, allow) =>
    run(process.execPath, ["apps/server/src/bin.ts", ...args, "--base-dir", home], { allow });
  await t3(["project", "add", workspace, "--title", "Fixture"]);
  const started = await t3(
    [
      "thread",
      "start",
      workspace,
      "first",
      "--title",
      "Fixture history",
      "--provider",
      "devReplay",
      "--model",
      "multi-turn",
      "--wait",
      "--json",
    ],
    [0, 2],
  );
  const json = started.slice(started.indexOf("{"), started.lastIndexOf("}") + 1);
  const { threadId } = JSON.parse(json);
  await t3(["thread", "send", threadId, "second", "--wait"], [0, 2]);
  return threadId;
}

const child = spawn(
  process.execPath,
  ["scripts/scenarios/start-app.ts", "mobile", home, serverPort, metroPort, deviceHost],
  {
    cwd: repo,
    env: {
      ...process.env,
      // start-app launches `vp`. The tool shell does not have it on PATH, and a
      // bare spawn then fails with EACCES instead of finding this checkout's shim.
      PATH: [path.join(repo, "node_modules/.bin"), process.env.PATH ?? ""].filter(Boolean).join(":"),
    },
    stdio: ["ignore", "pipe", "pipe"],
  },
);
const log = [];
const keep = (chunk) => {
  for (const line of chunk.toString().split(/\r?\n/)) {
    if (line.length === 0 || /pairingUrl:|Pair URL:|token=/i.test(line)) continue;
    console.error(`fixture_log ${line}`);
    log.push(line);
    if (log.length > 40) log.shift();
  }
};
child.stdout.on("data", keep);
child.stderr.on("data", keep);
child.once("exit", (code) => {
  console.error(`fixture_exit ${code ?? "signal"}`);
  console.error(redact(log.join("\n")));
  process.exit(code ?? 1);
});

try {
  await waitForServer();
  const threadId = await seed();
  const status = {
    baseDir: home,
    serverPort: Number(serverPort),
    metroPort: Number(metroPort),
    androidOrigin: `http://${deviceHost}:${serverPort}`,
    metroUrl: `http://${deviceHost}:${metroPort}`,
    projectTitle: "Fixture",
    threadTitle: "Fixture history",
    threadId,
  };
  await writeFile(statusPath, `${JSON.stringify(status)}\n`);
  console.log("fixture_ready");
} catch (error) {
  console.error(redact(error instanceof Error ? error.message : String(error)));
  console.error(redact(log.join("\n")));
  child.kill("SIGTERM");
  process.exit(1);
}
