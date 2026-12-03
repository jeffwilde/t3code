import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";

import {
  checkTrustedPath,
  checkTrustedTree,
  serverPathTrustPolicy,
  type PathTrustPolicy,
} from "./trustedPath.ts";

it.layer(NodeServices.layer)("installation path trust", (it) => {
  // The test user stands in for root and owns every fixture; the server is another user.
  const fixture = Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const root = yield* fs.realPath(yield* fs.makeTempDirectoryScoped());
    yield* fs.chmod(root, 0o755);
    const info = yield* fs.stat(root);
    const owner = Option.getOrThrow(info.uid);
    const group = Option.getOrThrow(info.gid);
    const policy: PathTrustPolicy = {
      serverUid: owner + 1,
      serverGids: [],
      ownerUids: [owner],
      checkAccess: false,
      trustedRoot: root,
    };
    const dir = Effect.fnUntraced(function* (relative: string, mode = 0o755) {
      const target = path.join(root, relative);
      yield* fs.makeDirectory(target, { recursive: true });
      yield* fs.chmod(target, mode);
      return target;
    });
    const file = Effect.fnUntraced(function* (relative: string, mode = 0o644) {
      const target = path.join(root, relative);
      yield* fs.makeDirectory(path.dirname(target), { recursive: true });
      yield* fs.writeFileString(target, `${relative}\n`);
      yield* fs.chmod(target, mode);
      return target;
    });
    return { root, owner, group, policy, dir, file, fs, path };
  });

  it.effect("trusts a declaration reached through links only its owner can change", () =>
    Effect.gen(function* () {
      const { policy, dir, file, fs, path, root } = yield* fixture;
      // A store-like layout: sticky and group-writable for a build group the server is not in.
      yield* dir("store", 0o1775);
      const stored = yield* file("store/abc-installation/installation.json", 0o444);
      yield* dir("etc/t3code");
      const declared = path.join(root, "etc/t3code/installation.json");
      yield* fs.symlink("../../store/abc-installation/installation.json", declared);

      expect(yield* checkTrustedPath(declared, "File", policy)).toEqual({
        trusted: true,
        realPath: stored,
      });
    }),
  );

  it.effect("rejects every way the server user could change what a path says", () =>
    Effect.gen(function* () {
      const { policy, owner, group, dir, file, fs, path, root } = yield* fixture;
      const target = yield* file("etc/t3code/installation.json");
      const check = (candidate: string, override: Partial<PathTrustPolicy> = {}) =>
        checkTrustedPath(candidate, "File", { ...policy, ...override }).pipe(
          Effect.map((trust) => (trust.trusted ? "trusted" : trust.reason)),
        );

      expect(yield* check(target)).toBe("trusted");
      expect(yield* check(target, { serverUid: owner })).toBe("server-is-owner");
      expect(yield* check(target, { ownerUids: [owner + 2] })).toBe("wrong-owner");
      expect(yield* check(target, { serverUid: undefined })).toBe("unverifiable-platform");
      expect(yield* check(path.join(root, "etc/t3code/absent.json"))).toBe("missing");
      expect(yield* check(path.join(root, "etc/t3code"))).toBe("wrong-type");

      yield* fs.chmod(target, 0o664);
      expect(yield* check(target)).toBe("trusted");
      expect(yield* check(target, { serverGids: [group] })).toBe("writable-by-server");
      yield* fs.chmod(target, 0o646);
      expect(yield* check(target)).toBe("writable-by-server");
      yield* fs.chmod(target, 0o644);

      // A writable directory anywhere above the file lets the server user swap it out.
      yield* fs.chmod(path.join(root, "etc"), 0o777);
      expect(yield* check(target)).toBe("writable-by-server");
      yield* fs.chmod(path.join(root, "etc"), 0o755);

      // A trusted link into a folder the server user can write.
      const writable = yield* dir("home/server", 0o777);
      yield* file("home/server/installation.json");
      const linked = path.join(root, "etc/t3code/linked.json");
      yield* fs.symlink(path.join(writable, "installation.json"), linked);
      expect(yield* check(linked)).toBe("writable-by-server");
    }),
  );

  it.effect("trusts a skill folder only when every file and link in it is safe", () =>
    Effect.gen(function* () {
      const { policy, dir, file, fs, path, root } = yield* fixture;
      yield* file("skills/upgrade/SKILL.md");
      yield* file("skills/upgrade/references/steps.md");
      yield* file("shared/scripts/run.sh", 0o555);
      yield* fs.symlink(
        path.join(root, "shared/scripts"),
        path.join(root, "skills/upgrade/scripts"),
      );
      const skill = path.join(root, "skills/upgrade");

      const trust = yield* checkTrustedTree(skill, policy);
      expect(trust.trusted && trust.files.map((entry) => entry.relativePath)).toEqual([
        "SKILL.md",
        "references/steps.md",
        "scripts/run.sh",
      ]);

      yield* dir("skills/upgrade/references", 0o777);
      const writable = yield* checkTrustedTree(skill, policy);
      expect(writable.trusted ? "trusted" : writable.reason).toBe("writable-by-server");
    }),
  );

  it.effect("refuses anything the running server's own user owns", () =>
    Effect.gen(function* () {
      const { file } = yield* fixture;
      const target = yield* file("etc/t3code/installation.json");
      const trust = yield* checkTrustedPath(target, "File", yield* serverPathTrustPolicy);
      expect(trust.trusted).toBe(false);
    }),
  );
});
