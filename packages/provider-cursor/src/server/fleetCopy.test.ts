import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import { afterEach, vi } from "vite-plus/test";

import { FLEET_COPY } from "./fleetCopy.ts";

/** Upstream advice that sends the user out of the app: environment edits, logs, account changes. */
const FORBIDDEN = /CURSOR_API_KEY|server logs|Upgrade|team admin|provider's environment/;

// auth.ts is upstream's sign-in, which fleet builds never construct (makeCursorAuthForBuild).
const VENDOR_ONLY = new Set(["auth.ts", "fleetCopy.ts"]);

const literals = (source: string) =>
  Array.from(source.matchAll(/"((?:[^"\\\n]|\\.)*)"|`((?:[^`\\]|\\.)*)`/g), (match) =>
    (match[1] ?? match[2] ?? "").replace(/\\(.)/g, "$1"),
  );

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

it.layer(NodeServices.layer)("fleet copy", (it) => {
  it.effect("covers every upstream text in this package that sends the user out of the app", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const directory = import.meta.dirname;
      const files = (yield* fileSystem.readDirectory(directory)).filter(
        (file) => file.endsWith(".ts") && !file.endsWith(".test.ts") && !VENDOR_ONLY.has(file),
      );
      expect(files).toContain("status.ts");
      const uncovered: string[] = [];
      for (const file of files) {
        const source = yield* fileSystem.readFileString(path.join(directory, file));
        for (const text of literals(source))
          if (FORBIDDEN.test(text) && /\s/.test(text) && !(text in FLEET_COPY))
            uncovered.push(`${file}: ${text}`);
      }
      expect(uncovered).toEqual([]);
    }),
  );
});

it("replaces them with facts", () => {
  for (const text of Object.values(FLEET_COPY)) expect(text).not.toMatch(FORBIDDEN);
});

it("applies only in fleet builds", async () => {
  const upstream = "Cursor SDK authentication failed. Check CURSOR_API_KEY.";
  const vendor = await import("./fleetCopy.ts");
  expect(vendor.fleetCopy(upstream)).toBe(upstream);
  vi.stubGlobal("__T3CODE_FLEET_PRIVATE__", true);
  vi.resetModules();
  const fleet = await import("./fleetCopy.ts");
  expect(fleet.fleetCopy(upstream)).toBe(FLEET_COPY[upstream]);
  expect(fleet.fleetCopyOptional(null)).toBeNull();
});
