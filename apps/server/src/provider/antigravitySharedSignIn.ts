import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";

/**
 * The Google sign-in `agy` keeps for an instance is one file under the instance's private profile.
 * The fleet moves that file between hosts as an opaque value that only `agy` ever reads: nothing
 * here parses it, and nothing but the file's own owner (the instance's profile directory) holds it.
 */

/** Large enough for any OAuth token file, small enough that a wrong file is refused. */
export const MAX_SHARED_SIGN_IN_BYTES = 64 * 1024;

export const antigravityTokenPath = (path: Path.Path, profileDirectory: string) =>
  path.join(profileDirectory, "antigravity-acp", "antigravity-oauth-token");

const SharedSignIn = Schema.Struct({
  v: Schema.Literal(1),
  file: Schema.String.check(Schema.isNonEmpty(), Schema.isMaxLength(MAX_SHARED_SIGN_IN_BYTES * 2)),
});
const decodeSharedSignIn = Schema.decodeUnknownOption(Schema.fromJsonString(SharedSignIn));

export function encodeSharedGoogleSignIn(bytes: Uint8Array): string {
  return JSON.stringify({ v: 1, file: Buffer.from(bytes).toString("base64") });
}

/** The token file's bytes, or none when the value is not a shared sign-in or is the wrong size. */
export function decodeSharedGoogleSignIn(secret: string): Option.Option<Uint8Array> {
  const decoded = decodeSharedSignIn(secret);
  if (Option.isNone(decoded)) return Option.none();
  const bytes = Buffer.from(decoded.value.file, "base64");
  return bytes.byteLength === 0 || bytes.byteLength > MAX_SHARED_SIGN_IN_BYTES
    ? Option.none()
    : Option.some(new Uint8Array(bytes));
}

/** This instance's own sign-in as a shareable value; none when it holds none. */
export const readSharedGoogleSignIn = Effect.fn("AntigravitySharedSignIn.read")(function* (
  profileDirectory: string,
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const bytes = yield* fileSystem
    .readFile(antigravityTokenPath(path, profileDirectory))
    .pipe(Effect.option);
  if (Option.isNone(bytes) || bytes.value.byteLength === 0)
    return Option.none<Redacted.Redacted<string>>();
  if (bytes.value.byteLength > MAX_SHARED_SIGN_IN_BYTES)
    return Option.none<Redacted.Redacted<string>>();
  return Option.some(Redacted.make(encodeSharedGoogleSignIn(bytes.value)));
});

/**
 * Puts a received sign-in in place (0600, written through a temporary file) and returns how to put
 * the previous state back, so a copy Google rejects leaves this host as it was.
 */
export const placeSharedGoogleSignIn = Effect.fn("AntigravitySharedSignIn.place")(function* (
  profileDirectory: string,
  bytes: Uint8Array,
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const target = antigravityTokenPath(path, profileDirectory);
  const previous = yield* fileSystem.readFile(target).pipe(Effect.option);
  yield* fileSystem.makeDirectory(path.dirname(target), { recursive: true, mode: 0o700 });
  const write = Effect.fn("AntigravitySharedSignIn.write")(function* (contents: Uint8Array) {
    const staging = `${target}.incoming`;
    yield* fileSystem.writeFile(staging, contents, { mode: 0o600 });
    yield* fileSystem.chmod(staging, 0o600);
    yield* fileSystem.rename(staging, target);
  });
  yield* write(bytes);
  const restore = Option.match(previous, {
    onNone: () => fileSystem.remove(target, { force: true }),
    onSome: (contents) => write(contents),
  }).pipe(Effect.ignore);
  return { restore };
});
