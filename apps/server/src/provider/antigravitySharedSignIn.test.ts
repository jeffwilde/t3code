import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Redacted from "effect/Redacted";

import {
  MAX_SHARED_SIGN_IN_BYTES,
  antigravityTokenPath,
  decodeSharedGoogleSignIn,
  encodeSharedGoogleSignIn,
  placeSharedGoogleSignIn,
  readSharedGoogleSignIn,
} from "./antigravitySharedSignIn.ts";

describe("shared Antigravity Google sign-in", () => {
  it("carries the token file as an opaque value and refuses anything else", () => {
    const file = new Uint8Array([1, 2, 3, 250]);
    const decoded = decodeSharedGoogleSignIn(encodeSharedGoogleSignIn(file));
    expect(Option.isSome(decoded) && Array.from(decoded.value)).toEqual([1, 2, 3, 250]);
    expect(Option.isNone(decodeSharedGoogleSignIn("not json"))).toBe(true);
    expect(Option.isNone(decodeSharedGoogleSignIn(JSON.stringify({ v: 2, file: "AA==" })))).toBe(
      true,
    );
    expect(
      Option.isNone(decodeSharedGoogleSignIn(encodeSharedGoogleSignIn(new Uint8Array()))),
    ).toBe(true);
    expect(
      Option.isNone(
        decodeSharedGoogleSignIn(
          encodeSharedGoogleSignIn(new Uint8Array(MAX_SHARED_SIGN_IN_BYTES + 1)),
        ),
      ),
    ).toBe(true);
  });

  it.effect("reads this instance's file, installs a copy, and puts the old state back", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const profile = yield* fs.makeTempDirectoryScoped({ prefix: "t3-agy-share-" });
      const target = antigravityTokenPath(path, profile);

      expect(Option.isNone(yield* readSharedGoogleSignIn(profile))).toBe(true);

      // A host with no sign-in takes a copy; a rejected copy removes it again.
      const first = yield* placeSharedGoogleSignIn(profile, new Uint8Array([9, 9]));
      expect(Array.from(yield* fs.readFile(target))).toEqual([9, 9]);
      expect(((yield* fs.stat(target)).mode & 0o777).toString(8)).toBe("600");
      const shared = yield* readSharedGoogleSignIn(profile);
      expect(Option.isSome(shared) && Redacted.value(shared.value)).toBe(
        encodeSharedGoogleSignIn(new Uint8Array([9, 9])),
      );
      yield* first.restore;
      expect(yield* fs.exists(target)).toBe(false);

      // A host that already has its own sign-in gets exactly that back.
      yield* fs.makeDirectory(path.dirname(target), { recursive: true });
      yield* fs.writeFile(target, new Uint8Array([7]));
      const second = yield* placeSharedGoogleSignIn(profile, new Uint8Array([8, 8, 8]));
      expect(Array.from(yield* fs.readFile(target))).toEqual([8, 8, 8]);
      yield* second.restore;
      expect(Array.from(yield* fs.readFile(target))).toEqual([7]);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});
