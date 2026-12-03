import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import { RepairKind } from "@t3tools/contracts";

import * as ServerConfig from "../config.ts";
import * as InstallationService from "./InstallationService.ts";
import { EXAMPLE_DECLARATION, writeExampleInstallation } from "./testing/exampleInstallation.ts";
import { serverPathTrustPolicy, type PathTrustPolicy } from "./trustedPath.ts";

it.layer(NodeServices.layer)("InstallationService", (it) => {
  const withService = <A, E>(
    options: { readonly declarationPath: string; readonly policy: PathTrustPolicy },
    use: (service: InstallationService.InstallationService["Service"]) => Effect.Effect<A, E>,
  ) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const base = yield* fs.makeTempDirectoryScoped();
      return yield* InstallationService.InstallationService.pipe(
        Effect.flatMap(use),
        Effect.provide(
          InstallationService.layerTest(options).pipe(
            Layer.provide(ServerConfig.layerTest(base, base)),
          ),
        ),
      );
    });

  const fixture = Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const root = yield* fs.realPath(yield* fs.makeTempDirectoryScoped());
    yield* fs.chmod(root, 0o755);
    const owner = Option.getOrThrow((yield* fs.stat(root)).uid);
    const declarationPath = yield* writeExampleInstallation(root);
    // The test user stands in for root; the server is someone else.
    const trusted: PathTrustPolicy = {
      serverUid: owner + 1,
      serverGids: [],
      ownerUids: [owner],
      checkAccess: false,
      trustedRoot: root,
    };
    return { declarationPath, trusted };
  });

  it.effect("publishes a trusted declaration's route, change policy and skill hashes", () =>
    Effect.gen(function* () {
      const { declarationPath, trusted } = yield* fixture;
      const snapshot = yield* withService(
        { declarationPath, policy: trusted },
        (service) => service.read,
      );
      expect(snapshot).toMatchObject({
        route: { id: "example-config", label: "Example configuration repository" },
        declarationTrusted: true,
        configOwnership: "declared",
        configRepositoryPath: "/srv/example-config",
        changePolicy: EXAMPLE_DECLARATION.changePolicy,
        declaration: { directory: { kind: "static" }, providers: EXAMPLE_DECLARATION.providers },
      });
      expect(snapshot.skills.map((skill) => skill.id)).toEqual(
        EXAMPLE_DECLARATION.skills.map((skill) => skill.id),
      );
      expect(snapshot.skills.every((skill) => /^sha256:[0-9a-f]{64}$/.test(skill.hash))).toBe(true);
    }),
  );

  it.effect("ignores a declaration in a path the server user can write", () =>
    Effect.gen(function* () {
      const { declarationPath } = yield* fixture;
      const policy = yield* serverPathTrustPolicy;
      const { snapshot, selections } = yield* withService({ declarationPath, policy }, (service) =>
        Effect.all({
          snapshot: service.read,
          selections: Effect.forEach(RepairKind.literals, (kind) =>
            service.selectSkills({ kind }).pipe(Effect.map((selection) => selection.source)),
          ),
        }),
      );
      expect(snapshot).toMatchObject({
        route: undefined,
        declarationTrusted: false,
        configOwnership: "declared",
        changePolicy: InstallationService.DEFAULT_CHANGE_POLICY,
        skills: [],
        declaration: undefined,
      });
      expect(new Set(selections)).toEqual(new Set(["diagnose-only"]));
    }),
  );

  it.effect("is app-owned with the asking change policy when nothing is declared", () =>
    Effect.gen(function* () {
      const { declarationPath, trusted } = yield* fixture;
      const snapshot = yield* withService(
        { declarationPath: `${declarationPath}.absent`, policy: trusted },
        (service) => service.read,
      );
      expect(snapshot).toMatchObject({
        declarationTrusted: false,
        configOwnership: "app-owned",
        changePolicy: InstallationService.DEFAULT_CHANGE_POLICY,
        declaration: undefined,
      });
    }),
  );
});
