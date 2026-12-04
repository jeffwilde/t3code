import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as PlatformError from "effect/PlatformError";

import {
  fleetLiveplaneRef,
  fleetRoboConfig,
  fleetTargetPin,
  readClientBootstrap,
} from "./fleetClientBootstrap.ts";

interface Entry {
  readonly uid: number;
  readonly mode: number;
  readonly contents?: string;
  readonly realPath?: string;
  readonly writable?: boolean;
}

const notFound = (method: string, path: string) =>
  PlatformError.systemError({
    _tag: "NotFound",
    module: "FileSystem",
    method,
    pathOrDescriptor: path,
  });

/** Paths map to owner, mode and contents; anything absent does not exist. */
const fakeFileSystem = (entries: Record<string, Entry>) =>
  FileSystem.layerNoop({
    realPath: (path) => {
      const entry = entries[path];
      return entry === undefined
        ? Effect.fail(notFound("realPath", path))
        : Effect.succeed(entry.realPath ?? path);
    },
    stat: (path) => {
      const entry = entries[path];
      return entry === undefined
        ? Effect.fail(notFound("stat", path))
        : Effect.succeed({
            type: entry.contents === undefined ? "Directory" : "File",
            mode: entry.mode,
            uid: Option.some(entry.uid),
          } as unknown as FileSystem.File.Info);
    },
    access: (path) =>
      entries[path]?.writable === false ? Effect.fail(notFound("access", path)) : Effect.void,
    readFileString: (path) => {
      const contents = entries[path]?.contents;
      return contents === undefined
        ? Effect.fail(notFound("readFileString", path))
        : Effect.succeed(contents);
    },
  });

const robo = {
  schemaVersion: 1,
  ownerIdentity: {
    kind: "robo",
    config: {
      issuer: "https://id.example",
      clientId: "fleet-app",
      audience: "https://api.example",
    },
  },
  directory: {
    kind: "liveplane",
    config: {
      ref: {
        audience: "https://directory.example",
        exactKeys: ["t3.fleet.v1"],
        governingAuthorityId: "robo",
        liveplaneId: "fleet",
        stateSetId: "fleet",
      },
      pinnedMembers: [{ environmentId: "env-a", origin: "https://a.example" }],
    },
  },
};

const read = (
  entries: Record<string, Entry>,
  candidates: ReadonlyArray<string>,
  platform: NodeJS.Platform = "darwin",
) =>
  readClientBootstrap(candidates, platform).pipe(
    Effect.provide(Layer.mergeAll(fakeFileSystem(entries), Path.layer)),
  );

describe("fleet client bootstrap", () => {
  it.effect("uses the first file the user cannot rewrite and skips missing ones", () =>
    Effect.gen(function* () {
      const result = yield* read(
        {
          "/Users/me/App/Resources/fleet-bootstrap.json": {
            uid: 501,
            mode: 0o644,
            contents: JSON.stringify({ schemaVersion: 1, ownerIdentity: { kind: "evil" } }),
          },
          "/Users/me/App/Resources": { uid: 501, mode: 0o755 },
          "/etc/robocode/fleet-bootstrap.json": {
            uid: 0,
            mode: 0o644,
            contents: JSON.stringify(robo),
          },
          "/etc/robocode": { uid: 0, mode: 0o755 },
        },
        [
          "/missing/fleet-bootstrap.json",
          "/Users/me/App/Resources/fleet-bootstrap.json",
          "/etc/robocode/fleet-bootstrap.json",
        ],
      );
      assert.strictEqual(result.path, "/etc/robocode/fleet-bootstrap.json");
      assert.deepEqual(result.refused, [
        { path: "/Users/me/App/Resources/fleet-bootstrap.json", reason: "writable" },
      ]);
      assert.deepEqual(fleetRoboConfig(result.bootstrap), robo.ownerIdentity.config);
      assert.strictEqual(
        fleetTargetPin(result.bootstrap),
        JSON.stringify(robo.directory.config.pinnedMembers),
      );
      assert.deepEqual(fleetLiveplaneRef(result.bootstrap), robo.directory.config.ref);
    }),
  );

  it("reads Robo settings from an installation that also names keys for other clients", () => {
    const installed = {
      ...robo,
      ownerIdentity: {
        kind: "robo",
        config: {
          ...robo.ownerIdentity.config,
          jwksUrl: "https://id.example/jwks.json",
          ownerGrant: { clients: ["fleet-app"], role: "owner", service: "t3:owner" },
        },
      },
    };
    assert.deepEqual(
      fleetRoboConfig(installed as Parameters<typeof fleetRoboConfig>[0]),
      robo.ownerIdentity.config,
    );
  });

  it.effect("trusts the Nix store and refuses group-writable or unreadable documents", () =>
    Effect.gen(function* () {
      const store = "/nix/store/abc-robocode-installation/fleet-bootstrap.json";
      const result = yield* read(
        {
          "/etc/a/fleet-bootstrap.json": { uid: 0, mode: 0o664, contents: JSON.stringify(robo) },
          "/etc/a": { uid: 0, mode: 0o755 },
          "/etc/b/fleet-bootstrap.json": { uid: 0, mode: 0o644, contents: "{ not json" },
          "/etc/b": { uid: 0, mode: 0o755 },
          "/etc/robocode/fleet-bootstrap.json": {
            uid: 501,
            mode: 0o666,
            realPath: store,
            contents: JSON.stringify({ schemaVersion: 1 }),
          },
          [store]: { uid: 501, mode: 0o666, contents: JSON.stringify({ schemaVersion: 1 }) },
        },
        [
          "/etc/a/fleet-bootstrap.json",
          "/etc/b/fleet-bootstrap.json",
          "/etc/robocode/fleet-bootstrap.json",
        ],
      );
      assert.deepEqual(result.refused, [
        { path: "/etc/a/fleet-bootstrap.json", reason: "writable" },
        { path: "/etc/b/fleet-bootstrap.json", reason: "invalid" },
      ]);
      assert.deepEqual(result.bootstrap, { schemaVersion: 1 });
      assert.isNull(fleetRoboConfig(result.bootstrap));
      assert.isNull(fleetTargetPin(result.bootstrap));
    }),
  );

  it.effect("on Windows, trusts only a file and folder the app cannot write", () =>
    Effect.gen(function* () {
      const file = "C:/Program Files/RoboCode/resources/fleet-bootstrap.json";
      const entries = (writable: boolean): Record<string, Entry> => ({
        [file]: { uid: 0, mode: 0o666, contents: JSON.stringify(robo), writable },
        ["C:/Program Files/RoboCode/resources"]: { uid: 0, mode: 0o777, writable },
      });
      const locked = yield* read(entries(false), [file], "win32");
      const open = yield* read(entries(true), [file], "win32");
      assert.strictEqual(locked.path, file);
      assert.isNull(open.bootstrap);
    }),
  );
});
