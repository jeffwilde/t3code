import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import { Command } from "effect/cli";

import { stampUpdateManifest } from "./lib/update-manifest.ts";
import {
  mergePlatformUpdateManifests,
  mergeUpdateManifestsCommand,
  parsePlatformUpdateManifest,
  serializePlatformUpdateManifest,
} from "./merge-update-manifests.ts";

const runCli = Command.runWith(mergeUpdateManifestsCommand, { version: "0.0.0" });

describe("merge-update-manifests", () => {
  it("merges arm64 and x64 macOS update manifests into one multi-arch manifest", () => {
    const arm64 = parsePlatformUpdateManifest(
      "mac",
      `version: 0.0.4
files:
  - url: T3-Code-0.0.4-arm64.zip
    sha512: arm64zip
    size: 125621344
  - url: T3-Code-0.0.4-arm64.dmg
    sha512: arm64dmg
    size: 131754935
path: T3-Code-0.0.4-arm64.zip
sha512: arm64zip
releaseDate: '2026-03-07T10:32:14.587Z'
`,
      "latest-mac.yml",
    );

    const x64 = parsePlatformUpdateManifest(
      "mac",
      `version: 0.0.4
files:
  - url: T3-Code-0.0.4-x64.zip
    sha512: x64zip
    size: 132000112
  - url: T3-Code-0.0.4-x64.dmg
    sha512: x64dmg
    size: 138148807
path: T3-Code-0.0.4-x64.zip
sha512: x64zip
releaseDate: '2026-03-07T10:36:07.540Z'
`,
      "latest-mac-x64.yml",
    );

    const merged = mergePlatformUpdateManifests("mac", arm64, x64);

    assert.equal(merged.version, "0.0.4");
    assert.equal(merged.releaseDate, "2026-03-07T10:36:07.540Z");
    assert.deepStrictEqual(
      merged.files.map((file) => file.url),
      [
        "T3-Code-0.0.4-arm64.zip",
        "T3-Code-0.0.4-arm64.dmg",
        "T3-Code-0.0.4-x64.zip",
        "T3-Code-0.0.4-x64.dmg",
      ],
    );

    const serialized = serializePlatformUpdateManifest("mac", merged);
    assert.ok(!serialized.includes("path:"));
    assert.equal((serialized.match(/- url:/g) ?? []).length, 4);
  });

  it("rejects mismatched manifest versions", () => {
    const primary = parsePlatformUpdateManifest(
      "win",
      `version: 0.0.4
files:
  - url: T3-Code-0.0.4-arm64.exe
    sha512: arm64exe
    size: 1
releaseDate: '2026-03-07T10:32:14.587Z'
`,
      "latest-win-arm64.yml",
    );

    const secondary = parsePlatformUpdateManifest(
      "win",
      `version: 0.0.5
files:
  - url: T3-Code-0.0.5-x64.exe
    sha512: x64exe
    size: 1
releaseDate: '2026-03-07T10:36:07.540Z'
`,
      "latest-win-x64.yml",
    );

    assert.throws(
      () => mergePlatformUpdateManifests("win", primary, secondary),
      /different versions/,
    );
  });

  it("preserves quoted scalars as strings", () => {
    const manifest = parsePlatformUpdateManifest(
      "mac",
      `version: '1.0'
files:
  - url: T3-Code-1.0-x64.zip
    sha512: zipsha
    size: 1
releaseName: 'true'
minimumSystemVersion: '13.0'
stagingPercentage: 50
releaseDate: '2026-03-07T10:36:07.540Z'
`,
      "latest-mac.yml",
    );

    assert.equal(manifest.version, "1.0");
    assert.equal(manifest.extras.releaseName, "true");
    assert.equal(manifest.extras.minimumSystemVersion, "13.0");
    assert.equal(manifest.extras.stagingPercentage, 50);
  });

  it("round-trips numeric-looking versions as strings", () => {
    const original = parsePlatformUpdateManifest(
      "win",
      `version: '1.0'
files:
  - url: T3-Code-1.0-x64.exe
    sha512: exesha
    size: 1
releaseDate: '2026-03-07T10:36:07.540Z'
`,
      "latest-win-x64.yml",
    );

    const serialized = serializePlatformUpdateManifest("win", original);
    assert.ok(serialized.includes("version: '1.0'"));

    const reparsed = parsePlatformUpdateManifest("win", serialized, "latest-win-x64.yml");
    assert.equal(reparsed.version, "1.0");
  });

  const constrained = `version: '0.1.13'
files:
  - url: RoboCode-0.1.13-arm64.zip
    sha512: armsha
    size: 10
path: RoboCode-0.1.13-arm64.zip
sha512: armsha
backend:
  minServerVersion: '0.1.12'
  brokenServerVersions:
    - '0.1.11'
  orchestrationProtocol: 4
releaseDate: '2026-03-07T10:36:07.540Z'
`;

  it("keeps a session-server constraint on the updater manifest", () => {
    const manifest = parsePlatformUpdateManifest("mac", constrained, "latest-mac.yml");
    assert.deepEqual(manifest.backend, {
      minServerVersion: "0.1.12",
      brokenServerVersions: ["0.1.11"],
      orchestrationProtocol: 4,
    });
    const serialized = serializePlatformUpdateManifest("mac", manifest);
    assert.deepEqual(
      parsePlatformUpdateManifest("mac", serialized, "latest-mac.yml").backend,
      manifest.backend,
    );
  });

  it("omits backend from a normal updater manifest", () => {
    const manifest = parsePlatformUpdateManifest(
      "mac",
      `version: '0.1.13'
files:
  - url: RoboCode-0.1.13-arm64.zip
    sha512: armsha
    size: 10
releaseDate: '2026-03-07T10:36:07.540Z'
`,
      "latest-mac.yml",
    );
    assert.equal(manifest.backend, undefined);
    assert.isFalse(serializePlatformUpdateManifest("mac", manifest).includes("backend:"));
  });

  it("stamps the constraint into the fetched manifest without removing its other lines", () => {
    const original = `version: '0.1.13'
files:
  - url: RoboCode-0.1.13-arm64.zip
    sha512: armsha
    size: 10
path: RoboCode-0.1.13-arm64.zip
sha512: armsha
releaseDate: '2026-03-07T10:36:07.540Z'
`;
    const stamped = stampUpdateManifest(original, {
      minServerVersion: "0.1.12",
      brokenServerVersions: ["0.1.11"],
      orchestrationProtocol: 4,
    });
    assert.ok(stamped.includes("path: RoboCode-0.1.13-arm64.zip"));
    assert.deepEqual(parsePlatformUpdateManifest("mac", stamped, "latest-mac.yml").backend, {
      minServerVersion: "0.1.12",
      brokenServerVersions: ["0.1.11"],
      orchestrationProtocol: 4,
    });
    assert.equal(
      stampUpdateManifest(stamped, {
        minServerVersion: "0.1.12",
        brokenServerVersions: ["0.1.11"],
        orchestrationProtocol: 4,
      }),
      stamped,
    );
  });
});

it.layer(NodeServices.layer)("merge-update-manifests cli", (it) => {
  const arm64MacManifest = `version: 0.0.4
files:
  - url: T3-Code-0.0.4-arm64.zip
    sha512: arm64zip
    size: 125621344
  - url: T3-Code-0.0.4-arm64.dmg
    sha512: arm64dmg
    size: 131754935
path: T3-Code-0.0.4-arm64.zip
sha512: arm64zip
releaseDate: '2026-03-07T10:32:14.587Z'
`;

  const x64MacManifest = `version: 0.0.4
files:
  - url: T3-Code-0.0.4-x64.zip
    sha512: x64zip
    size: 132000112
  - url: T3-Code-0.0.4-x64.dmg
    sha512: x64dmg
    size: 138148807
path: T3-Code-0.0.4-x64.zip
sha512: x64zip
releaseDate: '2026-03-07T10:36:07.540Z'
`;

  it.effect("writes the merged manifest back to the primary path by default", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const baseDir = yield* fs.makeTempDirectoryScoped({
        prefix: "merge-update-manifests-cli-",
      });
      const primaryPath = path.join(baseDir, "latest-mac.yml");
      const secondaryPath = path.join(baseDir, "latest-mac-x64.yml");

      yield* fs.writeFileString(primaryPath, arm64MacManifest);
      yield* fs.writeFileString(secondaryPath, x64MacManifest);

      yield* runCli(["--platform", "mac", primaryPath, secondaryPath]);

      const merged = yield* fs.readFileString(primaryPath);
      assert.ok(merged.includes("T3-Code-0.0.4-arm64.zip"));
      assert.ok(merged.includes("T3-Code-0.0.4-x64.zip"));
      assert.ok(!merged.includes("path:"));
    }),
  );
});
