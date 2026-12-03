/**
 * The Liveplane fleet directory on a host. A verified Liveplane read or publish needs Liveplane's own
 * client, which this repository does not carry, so the installation provides a directory helper and
 * this adapter speaks only its JSON verbs: `members`, `host-records` and `publish-host-record KEY`.
 * Its answers are untrusted: members are candidates for the owner to add, never members.
 */
import { FleetError, FleetHostRecord, type FleetMember } from "@t3tools/contracts";
import { parseFleetTargets } from "@t3tools/shared/fleetTopology";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import * as ProcessRunner from "../../../processRunner.ts";

export interface LiveplaneDirectoryConfig {
  readonly command: readonly [string, ...Array<string>];
  readonly hostRecordKey: string;
}

const KEY = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const MAX_OUTPUT_BYTES = 1024 * 1024;
const HELPER_TIMEOUT = "30 seconds";

/** The server's part of the installation's directory config; clients read their own part. */
export function liveplaneDirectoryConfig(
  config: Readonly<Record<string, unknown>> | undefined,
): LiveplaneDirectoryConfig | undefined {
  const command = config?.command;
  const hostRecordKey = config?.hostRecordKey;
  if (
    !Array.isArray(command) ||
    command.length < 1 ||
    command.length > 16 ||
    !command.every((part) => typeof part === "string" && part.length > 0 && part.length <= 4096) ||
    !(command[0] as string).startsWith("/") ||
    typeof hostRecordKey !== "string" ||
    !KEY.test(hostRecordKey)
  ) {
    return undefined;
  }
  return { command: command as [string, ...Array<string>], hostRecordKey };
}

const helperFailed = (verb: string) =>
  new FleetError({ reason: "unavailable", detail: `The directory helper could not ${verb}.` });

const encodeRecord = Schema.encodeEffect(Schema.fromJsonString(FleetHostRecord));
const decodeRecords = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Array(Schema.Unknown).check(Schema.isMaxLength(128))),
);
const decodeRecord = Schema.decodeUnknownOption(FleetHostRecord);

const runHelper = Effect.fn("LiveplaneDirectory.runHelper")(function* (
  config: LiveplaneDirectoryConfig,
  args: ReadonlyArray<string>,
  stdin?: string,
) {
  const runner = yield* ProcessRunner.ProcessRunner;
  const [command, ...prefix] = config.command;
  const verb = args[0] ?? "answer";
  const output = yield* runner
    .run({
      command,
      args: [...prefix, ...args],
      timeout: HELPER_TIMEOUT,
      maxOutputBytes: MAX_OUTPUT_BYTES,
      ...(stdin === undefined ? {} : { stdin }),
    })
    .pipe(Effect.mapError(() => helperFailed(verb)));
  if (output.timedOut || output.code !== 0) return yield* helperFailed(verb);
  return output.stdout;
});

/** Hosts the directory lists, as candidates; named by the first label of their origin's hostname. */
export const readCandidates = Effect.fn("LiveplaneDirectory.readCandidates")(function* (
  config: LiveplaneDirectoryConfig,
) {
  const targets = parseFleetTargets((yield* runHelper(config, ["members"])).trim());
  if (targets === null) return yield* helperFailed("list the members");
  return targets.map((target): FleetMember => ({
    environmentId: target.environmentId as FleetMember["environmentId"],
    name: new URL(target.origin).hostname.split(".")[0] || target.environmentId,
    origin: target.origin,
  }));
});

/** Each record decoded on its own, so one malformed record does not hide the others. */
export const readHostRecords = Effect.fn("LiveplaneDirectory.readHostRecords")(function* (
  config: LiveplaneDirectoryConfig,
) {
  const entries = decodeRecords(yield* runHelper(config, ["host-records"]));
  if (Option.isNone(entries)) return yield* helperFailed("read the host records");
  return entries.value.flatMap((entry) => Option.toArray(decodeRecord(entry)));
});

export const publishHostRecord = Effect.fn("LiveplaneDirectory.publishHostRecord")(function* (
  config: LiveplaneDirectoryConfig,
  record: FleetHostRecord,
) {
  const json = yield* encodeRecord(record).pipe(
    Effect.mapError(() => helperFailed("publish this host's record")),
  );
  yield* runHelper(config, ["publish-host-record", config.hostRecordKey], json);
});
