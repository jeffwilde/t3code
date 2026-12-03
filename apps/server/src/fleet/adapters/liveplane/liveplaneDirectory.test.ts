import { assert, it } from "@effect/vitest";
import type { FleetHostRecord } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import * as ProcessRunner from "../../../processRunner.ts";
import {
  liveplaneDirectoryConfig,
  publishHostRecord,
  readCandidates,
  readHostRecords,
} from "./liveplaneDirectory.ts";

const config = {
  command: ["/nix/store/example-directory/bin/fleet-directory"] as [string],
  hostRecordKey: "t3.fleet.host.alpha.v1",
};

const record = {
  environmentId: "host-alpha",
  name: "alpha",
  observedAt: "2026-12-03T00:00:00.000Z",
  serverVersion: "0.0.0-test",
  installation: {
    evidence: { executableRealPath: "/opt/t3/bin/t3", readOnly: false },
    configOwnership: "app-owned",
    skillHashes: {},
    declarationTrusted: false,
  },
  change: { policy: { push: "pull-request", deploy: "automatic" } },
  providers: [],
} as unknown as FleetHostRecord;

interface Call {
  readonly args: ReadonlyArray<string>;
  readonly stdin: string | undefined;
}

/** A helper that answers each verb with `answers[verb]`, exit code 0 unless the answer is a number. */
const helper = (answers: Record<string, string | number>, calls: Array<Call>) =>
  ProcessRunner.ProcessRunner.of({
    run: (input) =>
      Effect.sync(() => {
        calls.push({ args: input.args, stdin: input.stdin });
        const answer = answers[input.args[0] ?? ""] ?? 1;
        return {
          stdout: typeof answer === "string" ? answer : "",
          stderr: "",
          code: ChildProcessSpawner.ExitCode(typeof answer === "number" ? answer : 0),
          timedOut: false,
          stdoutTruncated: false,
          stderrTruncated: false,
          stdoutInvalidUtf8: false,
          stderrInvalidUtf8: false,
        };
      }),
  });

it("reads the server's part of the directory config and nothing looser", () => {
  assert.deepStrictEqual(
    liveplaneDirectoryConfig({ ...config, ref: { liveplaneId: "client side only" } }),
    config,
  );
  assert.isUndefined(liveplaneDirectoryConfig(undefined));
  assert.isUndefined(liveplaneDirectoryConfig({ ...config, command: ["fleet-directory"] }));
  assert.isUndefined(liveplaneDirectoryConfig({ ...config, command: [] }));
  assert.isUndefined(liveplaneDirectoryConfig({ ...config, hostRecordKey: "../escape" }));
});

it.effect("lists the directory's hosts as candidates and refuses an unreadable list", () =>
  Effect.gen(function* () {
    const calls: Array<Call> = [];
    const members = JSON.stringify([
      { environmentId: "host-alpha", origin: "https://alpha.fleet.test" },
      { environmentId: "host-beta", origin: "https://beta.fleet.test" },
    ]);
    const candidates = yield* readCandidates(config).pipe(
      Effect.provideService(ProcessRunner.ProcessRunner, helper({ members }, calls)),
    );
    assert.deepStrictEqual(candidates as ReadonlyArray<unknown>, [
      { environmentId: "host-alpha", name: "alpha", origin: "https://alpha.fleet.test" },
      { environmentId: "host-beta", name: "beta", origin: "https://beta.fleet.test" },
    ]);
    assert.deepStrictEqual(calls[0]?.args, ["members"]);
    const malformed = yield* Effect.flip(
      readCandidates(config).pipe(
        Effect.provideService(
          ProcessRunner.ProcessRunner,
          helper({ members: '[{"environmentId":"x","origin":"http://x"}]' }, []),
        ),
      ),
    );
    assert.strictEqual(malformed.reason, "unavailable");
  }),
);

it.effect("keeps each valid host record and drops a malformed one", () =>
  Effect.gen(function* () {
    const records = yield* readHostRecords(config).pipe(
      Effect.provideService(
        ProcessRunner.ProcessRunner,
        helper({ "host-records": JSON.stringify([record, { environmentId: "broken" }]) }, []),
      ),
    );
    assert.deepStrictEqual(
      records.map((entry) => entry.environmentId),
      ["host-alpha"],
    );
  }),
);

it.effect(
  "publishes this host's record on stdin under its own key and reports a failing helper",
  () =>
    Effect.gen(function* () {
      const calls: Array<Call> = [];
      yield* publishHostRecord(config, record).pipe(
        Effect.provideService(
          ProcessRunner.ProcessRunner,
          helper({ "publish-host-record": "" }, calls),
        ),
      );
      assert.deepStrictEqual(calls[0]?.args, ["publish-host-record", "t3.fleet.host.alpha.v1"]);
      assert.strictEqual(JSON.parse(calls[0]?.stdin ?? "{}").environmentId, "host-alpha");
      const failed = yield* Effect.flip(
        publishHostRecord(config, record).pipe(
          Effect.provideService(
            ProcessRunner.ProcessRunner,
            helper({ "publish-host-record": 3 }, []),
          ),
        ),
      );
      assert.strictEqual(failed.reason, "unavailable");
    }),
);
