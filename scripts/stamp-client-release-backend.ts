#!/usr/bin/env node

import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import { Argument, Command } from "effect/cli";

import { parseClientReleaseBackend, stampUpdateManifest } from "./lib/update-manifest.ts";

const DECLARATION = "apps/desktop/client-release-backend.json";

/** A normal release has no declaration, and its updater manifests stay as they are. */
export const stampClientReleaseBackend = Effect.fn("stampClientReleaseBackend")(function* (
  releaseAssetsDirArg: string,
  declarationArg?: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const declarationPath = path.resolve(declarationArg ?? DECLARATION);
  if (!(yield* fs.exists(declarationPath))) return 0;
  const backend = parseClientReleaseBackend(JSON.parse(yield* fs.readFileString(declarationPath)));
  const releaseAssetsDir = path.resolve(releaseAssetsDirArg);
  const names = (yield* fs.readDirectory(releaseAssetsDir)).filter(
    (name) => name.endsWith(".yml") && !name.startsWith("builder-debug"),
  );
  yield* Effect.forEach(
    names,
    (name) => {
      const file = path.join(releaseAssetsDir, name);
      return fs.readFileString(file).pipe(
        Effect.flatMap((raw) => fs.writeFileString(file, stampUpdateManifest(raw, backend))),
      );
    },
    { discard: true },
  );
  return names.length;
});

export const stampClientReleaseBackendCommand = Command.make(
  "stamp-client-release-backend",
  {
    releaseAssetsDir: Argument.String("release-assets-dir").pipe(
      Argument.withDescription("Directory containing the desktop updater manifests."),
    ),
  },
  ({ releaseAssetsDir }) =>
    stampClientReleaseBackend(releaseAssetsDir).pipe(Effect.asVoid),
).pipe(
  Command.withDescription(
    "Add the optional session-server constraint to desktop updater manifests. A release without apps/desktop/client-release-backend.json is left unchanged.",
  ),
);

if (import.meta.main) {
  Command.run(stampClientReleaseBackendCommand, { version: "0.0.0" }).pipe(
    Effect.provide(NodeServices.layer),
    NodeRuntime.runMain,
  );
}
