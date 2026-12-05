// @effect-diagnostics nodeBuiltinImport:off - fake CLIs are written as executable scripts.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";

import { findOtherInstalls } from "./otherInstalls.ts";

const fakeCli = (directory: string, version: string) => {
  NodeFS.mkdirSync(directory, { recursive: true });
  const file = NodePath.join(directory, "claude");
  NodeFS.writeFileSync(file, `#!/bin/sh\necho "${version} (Claude Code)"\n`, { mode: 0o755 });
  return file;
};

// mack: the fleet's pinned claude is first on PATH; an auto-updated copy sits in ~/.local/bin.
it.effect("lists the stray install beside the pinned one, with its version", () =>
  Effect.gen(function* () {
    const root = NodeFS.realpathSync(
      NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "installs-")),
    );
    const home = NodePath.join(root, "home");
    const pinned = NodePath.join(root, "nix-profile", "bin");
    fakeCli(pinned, "2.1.332");
    const stray = fakeCli(NodePath.join(home, ".local", "bin"), "2.1.335");

    const others = yield* findOtherInstalls("claude", "claude").pipe(
      Effect.provideService(HostProcess.Environment, {
        HOME: home,
        PATH: `${pinned}:/usr/bin:/bin`,
      }),
      Effect.provideService(HostProcess.Platform, "darwin"),
      Effect.provide(NodeServices.layer),
    );
    assert.deepStrictEqual(others, [
      { path: stray, label: "~/.local/bin/claude", version: "2.1.335" },
    ]);

    // Picking the stray one explicitly lists the pinned one instead.
    const picked = yield* findOtherInstalls("claude", stray).pipe(
      Effect.provideService(HostProcess.Environment, {
        HOME: home,
        PATH: `${pinned}:/usr/bin:/bin`,
      }),
      Effect.provideService(HostProcess.Platform, "darwin"),
      Effect.provide(NodeServices.layer),
    );
    assert.deepStrictEqual(
      picked.map((install) => install.version),
      ["2.1.332"],
    );
    NodeFS.rmSync(root, { recursive: true, force: true });
  }),
);
