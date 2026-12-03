/**
 * Vibe 3.1 keeps its sign-in key in the OS keyring (`ai.mistral.vibe` / `MISTRAL_API_KEY`; macOS
 * through `/usr/bin/security`) or `$VIBE_HOME/.env` (default `~/.vibe/.env`, python-dotenv, 0600).
 * Vibe loads `.env` before it reads the keyring, so a key written there is the one it uses.
 */
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import { ChildProcess } from "effect/process";
import { spawnAndCollect } from "@t3tools/provider-core/server/snapshotProbe";

export const VIBE_KEY_NAME = "MISTRAL_API_KEY";
export const VIBE_KEYRING_SERVICE = "ai.mistral.vibe";
const MACOS_SECURITY = "/usr/bin/security";

/** Mistral keys are short tokens; anything else would corrupt the `.env` file. */
export const isPlausibleMistralKey = (value: string) => /^[A-Za-z0-9._~+/=-]{16,512}$/.test(value);

export function vibeHomeDirectory(
  environment: NodeJS.ProcessEnv,
  homeDirectory: string,
  path: Path.Path,
): string {
  const configured = environment.VIBE_HOME?.trim();
  return configured ? configured : path.join(homeDirectory, ".vibe");
}

const assignment = new RegExp(`^\\s*(?:export\\s+)?${VIBE_KEY_NAME}\\s*=(.*)$`);

/** The last `MISTRAL_API_KEY=` assignment, as python-dotenv reads it. */
export function readDotenvKey(text: string): string | undefined {
  let found: string | undefined;
  for (const line of text.split(/\r?\n/)) {
    const match = assignment.exec(line);
    if (!match) continue;
    let value = match[1]!.trim();
    const quote = value[0];
    if ((quote === "'" || quote === '"') && value.length >= 2) {
      const end = value.indexOf(quote, 1);
      value = end > 0 ? value.slice(1, end) : value.slice(1);
    } else {
      value = value.replace(/\s+#.*$/, "").trim();
    }
    found = value.length > 0 ? value : undefined;
  }
  return found;
}

/** Replaces every `MISTRAL_API_KEY=` line with one assignment, keeping the others. */
export function writeDotenvKey(text: string, key: string): string {
  const lines = text.length === 0 ? [] : text.replace(/\r?\n$/, "").split(/\r?\n/);
  const kept = lines.filter((line) => !assignment.test(line));
  // python-dotenv's set_key quotes values with single quotes by default.
  return [...kept, `${VIBE_KEY_NAME}='${key}'`].join("\n") + "\n";
}

export interface VibeKeyLocation {
  readonly environment: NodeJS.ProcessEnv;
  readonly homeDirectory: string;
  readonly platform: NodeJS.Platform;
}

export type VibeKeyRead =
  | { readonly found: true; readonly key: string; readonly source: "env-file" | "os-keyring" }
  | { readonly found: false; readonly reason: "signed-out" | "unreadable" };

export const readVibeKey = Effect.fn("readVibeKey")(function* (location: VibeKeyLocation) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const envFile = path.join(
    vibeHomeDirectory(location.environment, location.homeDirectory, path),
    ".env",
  );
  const text = yield* fileSystem.readFileString(envFile).pipe(Effect.option);
  const fromFile = Option.isSome(text) ? readDotenvKey(text.value) : undefined;
  if (fromFile && isPlausibleMistralKey(fromFile)) {
    return { found: true, key: fromFile, source: "env-file" } satisfies VibeKeyRead;
  }
  if (location.platform !== "darwin") {
    // A Secret Service keyring on Linux is not read here: that host keeps its own sign-in.
    return { found: false, reason: "unreadable" } satisfies VibeKeyRead;
  }
  const result = yield* spawnAndCollect(
    MACOS_SECURITY,
    ChildProcess.make(
      MACOS_SECURITY,
      ["find-generic-password", "-s", VIBE_KEYRING_SERVICE, "-a", VIBE_KEY_NAME, "-w"],
      { env: {} },
    ),
  ).pipe(Effect.scoped, Effect.timeoutOption("15 seconds"), Effect.option);
  const output = Option.flatten(result);
  if (Option.isNone(output)) return { found: false, reason: "unreadable" } satisfies VibeKeyRead;
  if (output.value.code !== 0) return { found: false, reason: "signed-out" } satisfies VibeKeyRead;
  const key = output.value.stdout.trim();
  return isPlausibleMistralKey(key)
    ? ({ found: true, key, source: "os-keyring" } satisfies VibeKeyRead)
    : ({ found: false, reason: "unreadable" } satisfies VibeKeyRead);
});

/** Writes the key where Vibe reads it first on this host: `$VIBE_HOME/.env`, owner-only. */
export const writeVibeKey = Effect.fn("writeVibeKey")(function* (
  location: Omit<VibeKeyLocation, "platform">,
  key: string,
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const home = vibeHomeDirectory(location.environment, location.homeDirectory, path);
  const envFile = path.join(home, ".env");
  yield* fileSystem.makeDirectory(home, { recursive: true, mode: 0o700 });
  const current = yield* fileSystem.readFileString(envFile).pipe(Effect.orElseSucceed(() => ""));
  // Installs are serialized by the auth flow's adoptCredentials, so one temp name suffices.
  const temp = `${envFile}.t3-install`;
  yield* fileSystem.writeFileString(temp, writeDotenvKey(current, key), { mode: 0o600 });
  yield* fileSystem.chmod(temp, 0o600);
  yield* fileSystem.rename(temp, envFile);
});
