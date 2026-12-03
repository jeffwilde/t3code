import { assert, it } from "@effect/vitest";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import * as InstallationService from "../installation/InstallationService.ts";
import * as ProcessRunner from "../processRunner.ts";
import { makeTestHost } from "./fleet.testkit.ts";
import * as FleetDirectory from "./FleetDirectory.ts";
import * as FleetHostRecords from "./FleetHostRecords.ts";
import { InProcessFleetNetwork } from "./FleetTransport.ts";

const COMMAND = "/nix/store/example-directory/bin/fleet-directory";

/** A directory helper listing beta and gamma, recording each call. */
const helper = (calls: Array<{ args: ReadonlyArray<string>; stdin: string | undefined }>) =>
  ProcessRunner.ProcessRunner.of({
    run: (input) =>
      Effect.sync(() => {
        calls.push({ args: input.args, stdin: input.stdin });
        return {
          stdout:
            input.args[0] === "members"
              ? JSON.stringify([
                  { environmentId: "host-beta", origin: "https://beta.fleet.test" },
                  { environmentId: "host-gamma", origin: "https://gamma.fleet.test" },
                ])
              : "",
          stderr: "",
          code: ChildProcessSpawner.ExitCode(0),
          timedOut: false,
          stdoutTruncated: false,
          stderrTruncated: false,
          stdoutInvalidUtf8: false,
          stderrInvalidUtf8: false,
        };
      }),
  });

const installation = (directory: unknown) =>
  Layer.succeed(InstallationService.InstallationService, {
    read: Effect.succeed({ declaration: { schemaVersion: 1, directory } }),
  } as unknown as InstallationService.InstallationService["Service"]);

const directoryOn = (
  host: Effect.Success<ReturnType<typeof makeTestHost>>,
  directory: unknown,
  calls: Array<{ args: ReadonlyArray<string>; stdin: string | undefined }>,
) =>
  Layer.build(
    FleetDirectory.layer.pipe(
      Layer.provide(installation(directory)),
      Layer.provide(Layer.succeed(ProcessRunner.ProcessRunner, helper(calls))),
      Layer.provide(
        Layer.succeed(
          FleetHostRecords.FleetHostRecords,
          Context.get(host.context, FleetHostRecords.FleetHostRecords),
        ),
      ),
    ),
  ).pipe(Effect.map((context) => Context.get(context, FleetDirectory.FleetDirectory)));

it.effect(
  "a host publishes its own record to the directory and keeps its hosts as candidates",
  () =>
    Effect.gen(function* () {
      const alpha = yield* makeTestHost(new InProcessFleetNetwork(), { name: "alpha" });
      const calls: Array<{ args: ReadonlyArray<string>; stdin: string | undefined }> = [];
      const directory = yield* directoryOn(
        alpha,
        {
          kind: "liveplane",
          config: { command: [COMMAND], hostRecordKey: "t3.fleet.host.alpha.v1" },
        },
        calls,
      );
      yield* directory.refresh;
      const published = calls.find((call) => call.args[0] === "publish-host-record");
      assert.deepStrictEqual(published?.args, ["publish-host-record", "t3.fleet.host.alpha.v1"]);
      assert.strictEqual(JSON.parse(published?.stdin ?? "{}").environmentId, alpha.environmentId);
      assert.deepStrictEqual(
        (yield* directory.candidates).map((candidate) => candidate.environmentId),
        ["host-beta", "host-gamma"],
      );
    }).pipe(Effect.scoped),
);

it.effect("without a helper command the directory runs nothing and lists nobody", () =>
  Effect.gen(function* () {
    const alpha = yield* makeTestHost(new InProcessFleetNetwork(), { name: "alpha" });
    const calls: Array<{ args: ReadonlyArray<string>; stdin: string | undefined }> = [];
    const directory = yield* directoryOn(
      alpha,
      { kind: "liveplane", config: { hostRecordKey: "t3.fleet.host.alpha.v1" } },
      calls,
    );
    yield* directory.refresh;
    assert.deepStrictEqual(calls, []);
    assert.deepStrictEqual(yield* directory.candidates, []);
  }).pipe(Effect.scoped),
);
