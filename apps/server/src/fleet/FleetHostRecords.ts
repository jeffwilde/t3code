/**
 * FleetHostRecords - this host's record for the fleet (HANDOFF 4.2), built from what the host
 * already knows: its descriptor, its installation, its change policy and its providers' snapshots;
 * and the records the other members serve.
 *
 * @module FleetHostRecords
 */
import {
  FleetError,
  isRegistryMistralVibeConfig,
  type EnvironmentId,
  type FleetHostRecord,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as InstallationService from "../installation/InstallationService.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as FleetChangePolicyStore from "./FleetChangePolicyStore.ts";
import * as FleetCredentials from "./FleetCredentials.ts";
import * as FleetHostKeys from "./FleetHostKeys.ts";
import { projectProvider } from "./fleetHostRecord.ts";
import { sharedSignInMethodOf } from "./providerCredentials.ts";
import * as FleetTransport from "./FleetTransport.ts";

export class FleetHostRecords extends Context.Service<
  FleetHostRecords,
  {
    readonly own: Effect.Effect<FleetHostRecord, FleetError>;
    /** This host's record, or a member's as that member serves it. */
    readonly read: (
      environmentId: EnvironmentId | undefined,
    ) => Effect.Effect<FleetHostRecord, FleetError>;
  }
>()("t3/fleet/FleetHostRecords") {}

export const make = Effect.gen(function* () {
  const environment = yield* ServerEnvironment.ServerEnvironment;
  const installation = yield* InstallationService.InstallationService;
  const providers = yield* ProviderRegistry.ProviderRegistry;
  const policies = yield* FleetChangePolicyStore.FleetChangePolicyStore;
  const transport = yield* FleetTransport.FleetTransport;
  const { identity } = yield* FleetHostKeys.FleetHostKeys;
  const credentials = yield* FleetCredentials.FleetCredentials;
  const settings = yield* ServerSettings.ServerSettingsService;

  const own = Effect.gen(function* () {
    const descriptor = yield* environment.getDescriptor;
    const snapshot = yield* installation.read;
    const policy = yield* policies.effective;
    const instances = yield* settings.getSettings.pipe(
      Effect.map((current) => current.providerInstances),
      Effect.orElseSucceed(() => ({})),
    );
    // The registry's Mistral Vibe is the dedicated Mistral agent again; the fleet sees that one.
    const list = (yield* providers.getProviders).filter(
      (provider) =>
        provider.driver !== "acpRegistry" ||
        !isRegistryMistralVibeConfig(instances[provider.instanceId]?.config),
    );
    // A signed-in agent whose sign-in the fleet shares says how, and which credential it holds.
    const shared = Effect.fn("FleetHostRecords.shared")(function* (
      provider: (typeof list)[number],
    ) {
      const method = sharedSignInMethodOf(provider.driver);
      if (method === undefined || provider.auth.status !== "authenticated") return {};
      if (method.mode !== "fleet-replicable") return { scope: method.mode };
      const fingerprint = yield* credentials
        .localFingerprint(provider.instanceId, method.methodId)
        .pipe(Effect.orElseSucceed(() => Option.none<string>()));
      return Option.match(fingerprint, {
        onNone: () => ({}),
        onSome: (keyFingerprint) => ({ scope: method.mode, keyFingerprint }),
      });
    });
    const projected = yield* Effect.forEach(list, (provider) =>
      Effect.map(shared(provider), (auth) => {
        const entry = projectProvider(provider, new Map());
        return { ...entry, auth: { ...entry.auth, ...auth } };
      }),
    );
    return {
      environmentId: descriptor.environmentId,
      name: descriptor.label,
      observedAt: DateTime.formatIso(yield* DateTime.now),
      serverVersion: descriptor.serverVersion,
      installation: {
        ...(snapshot.route === undefined ? {} : { route: snapshot.route }),
        evidence: snapshot.evidence,
        configOwnership: snapshot.configOwnership,
        skillHashes: Object.fromEntries(snapshot.skills.map((skill) => [skill.id, skill.hash])),
        declarationTrusted: snapshot.declarationTrusted,
      },
      change: { policy },
      // Declared versions reach the record once the installation snapshot carries them (W2).
      providers: projected,
      hostKeys: { signing: { ...identity.signing }, sealing: { ...identity.sealing } },
      credentials: (yield* credentials.summaries).map((summary) =>
        summary.exposedTo.length === 0
          ? summary.credential
          : { ...summary.credential, exposedTo: summary.exposedTo },
      ),
    } satisfies FleetHostRecord;
  }).pipe(Effect.withSpan("FleetHostRecords.own"));

  const read = Effect.fn("FleetHostRecords.read")(function* (
    environmentId: EnvironmentId | undefined,
  ) {
    const self = yield* environment.getEnvironmentId;
    if (environmentId === undefined || environmentId === self) return yield* own;
    return yield* transport.readHostRecord(environmentId);
  });

  return FleetHostRecords.of({ own, read });
});

export const layer = Layer.effect(FleetHostRecords, make);
