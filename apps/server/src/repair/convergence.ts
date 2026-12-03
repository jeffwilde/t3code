import type {
  FleetHostProvider,
  RepairDescriptor,
  RepairKind,
  ServerProvider,
} from "@t3tools/contracts";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";

/** What a host publishes about one provider: its own snapshot, or a fleet member's record. */
export type PublishedProvider = ServerProvider | FleetHostProvider;

const isSnapshot = (provider: PublishedProvider): provider is ServerProvider =>
  "skills" in provider;

const descriptorsOf = (provider: PublishedProvider): ReadonlyArray<RepairDescriptor> =>
  !isSnapshot(provider)
    ? (provider.repair ?? [])
    : [provider.versionAdvisory?.repair, provider.auth.repair].filter(
        (repair): repair is RepairDescriptor => repair !== undefined,
      );

const subjectMatches = (descriptor: RepairDescriptor, provider: PublishedProvider) =>
  descriptor.subject.instanceId !== undefined
    ? provider.instanceId === descriptor.subject.instanceId
    : descriptor.subject.driver === undefined || provider.driver === descriptor.subject.driver;

const stillBroken = (kind: RepairKind, provider: PublishedProvider): boolean => {
  if (descriptorsOf(provider).some((repair) => repair.kind === kind)) return true;
  if (!isSnapshot(provider)) return false;
  switch (kind) {
    case "provider.version":
      return (
        provider.versionAdvisory?.status === "behind_latest" && !provider.versionAdvisory.canUpdate
      );
    case "provider.auth":
      return provider.auth.status === "unauthenticated";
    case "provider.missing":
      return !provider.installed;
    default:
      return false;
  }
};

/** True once no published provider the descriptor names still shows its problem. */
export function isRepairConverged(
  descriptor: RepairDescriptor,
  providers: ReadonlyArray<PublishedProvider>,
): boolean {
  return !providers.some(
    (provider) => subjectMatches(descriptor, provider) && stillBroken(descriptor.kind, provider),
  );
}

export type ConvergenceResult = "converged" | "timed-out";

/**
 * Refreshes what the hosts publish until the repair shows as converged everywhere, or gives up
 * after `timeout`. A refresh that fails counts as not converged yet.
 */
export const awaitRepairConvergence = Effect.fn("RepairConvergence.await")(function* <E, R>(input: {
  readonly descriptor: RepairDescriptor;
  readonly refresh: Effect.Effect<ReadonlyArray<PublishedProvider>, E, R>;
  readonly every?: Duration.Input;
  readonly timeout?: Duration.Input;
}) {
  const check = input.refresh.pipe(
    Effect.map((providers) => isRepairConverged(input.descriptor, providers)),
    Effect.orElseSucceed(() => false),
  );
  return yield* check.pipe(
    Effect.repeat({
      schedule: Schedule.spaced(input.every ?? Duration.seconds(30)),
      until: (converged) => converged,
    }),
    Effect.map((converged): ConvergenceResult => (converged ? "converged" : "timed-out")),
    Effect.timeoutOrElse({
      duration: input.timeout ?? Duration.minutes(30),
      orElse: () => Effect.succeed<ConvergenceResult>("timed-out"),
    }),
  );
});
