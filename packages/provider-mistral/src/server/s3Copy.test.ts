import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

/** Advice that sends the user out of the app: environment edits, PATH, shell commands, logs. */
const FORBIDDEN =
  /MISTRAL_API_KEY|\bPATH\b|--version|server logs|Upgrade|environment variable|in a terminal/;

const literals = (source: string) =>
  Array.from(source.matchAll(/"((?:[^"\\\n]|\\.)*)"|`((?:[^`\\]|\\.)*)`/g), (match) =>
    (match[1] ?? match[2] ?? "").replace(/\\(.)/g, "$1"),
  );

it.layer(NodeServices.layer)("Mistral copy", (it) => {
  it.effect("never tells the user to leave the app", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const roots = [import.meta.dirname, path.join(import.meta.dirname, "..")];
      const offending: string[] = [];
      let files = 0;
      for (const directory of roots) {
        for (const file of yield* fileSystem.readDirectory(directory)) {
          if (!file.endsWith(".ts") || file.endsWith(".test.ts")) continue;
          files += 1;
          const source = yield* fileSystem.readFileString(path.join(directory, file));
          for (const text of literals(source))
            if (/\s/.test(text) && FORBIDDEN.test(text)) offending.push(`${file}: ${text}`);
        }
      }
      expect(files).toBeGreaterThan(10);
      expect(offending).toEqual([]);
    }),
  );
});
