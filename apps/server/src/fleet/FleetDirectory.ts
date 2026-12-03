/**
 * FleetDirectory - publishes this host's record to the installation's Liveplane directory and keeps
 * the hosts it lists as candidates. Candidates are never members: a host is pinned only from the
 * owner's approval (trust design 4.2-4.5), which the owner's client sends itself on attach.
 */
import type { FleetMember } from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as Schedule from "effect/Schedule";

import * as InstallationService from "../installation/InstallationService.ts";
import * as ProcessRunner from "../processRunner.ts";
import * as LiveplaneDirectory from "./adapters/liveplane/liveplaneDirectory.ts";
import * as FleetHostRecords from "./FleetHostRecords.ts";

export class FleetDirectory extends Context.Service<
  FleetDirectory,
  {
    /** The hosts the directory listed at its last read; empty when the installation names none. */
    readonly candidates: Effect.Effect<ReadonlyArray<FleetMember>>;
    /** Publishes this host's record and reads the candidates once; the layer repeats it. */
    readonly refresh: Effect.Effect<void>;
  }
>()("t3/fleet/FleetDirectory") {}

const REFRESH_EVERY = "5 minutes";

const make = Effect.gen(function* () {
  const installation = yield* InstallationService.InstallationService;
  const records = yield* FleetHostRecords.FleetHostRecords;
  const runner = yield* ProcessRunner.ProcessRunner;
  const candidates = yield* Ref.make<ReadonlyArray<FleetMember>>([]);

  const refresh = Effect.gen(function* () {
    const directory = (yield* installation.read).declaration?.directory;
    const config =
      directory?.kind === "liveplane"
        ? LiveplaneDirectory.liveplaneDirectoryConfig(directory.config)
        : undefined;
    if (config === undefined) return yield* Ref.set(candidates, []);
    yield* LiveplaneDirectory.publishHostRecord(config, yield* records.own).pipe(
      Effect.catch((error) => Effect.logWarning("Could not publish this host's record", error)),
    );
    yield* Ref.set(candidates, yield* LiveplaneDirectory.readCandidates(config));
  }).pipe(
    Effect.provideService(ProcessRunner.ProcessRunner, runner),
    Effect.catch((error) => Effect.logWarning("Could not read the fleet directory", error)),
    Effect.withSpan("FleetDirectory.refresh"),
  );

  yield* refresh.pipe(Effect.repeat(Schedule.spaced(REFRESH_EVERY)), Effect.forkScoped);
  return FleetDirectory.of({ candidates: Ref.get(candidates), refresh });
});

export const layer = Layer.effect(FleetDirectory, make);
