import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import { writeDeployApproval } from "./deployApproval.ts";

const revision = "0123456789abcdef0123456789abcdef01234567";

it.layer(NodeServices.layer)("writeDeployApproval", (it) => {
  it.effect("writes an owner-only approval for a full revision", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const approvalsDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-approvals-" });
      const target = yield* writeDeployApproval({ approvalsDir, revision, operationId: "op-1" });
      assert.strictEqual(target, path.join(approvalsDir, `${revision}.json`));
      const written = JSON.parse(yield* fs.readFileString(target));
      assert.strictEqual(written.revision, revision);
      assert.strictEqual(written.operationId, "op-1");
      assert.strictEqual((yield* fs.stat(target)).mode & 0o777, 0o600);
      assert.deepStrictEqual(yield* fs.readDirectory(approvalsDir), [`${revision}.json`]);
    }).pipe(Effect.scoped),
  );

  it.effect("refuses anything but a 40-hex revision", () =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(
        writeDeployApproval({ approvalsDir: "/nonexistent", revision: "main", operationId: "op" }),
      );
      assert.strictEqual(error.reason, "invalid-revision");
    }),
  );
});
