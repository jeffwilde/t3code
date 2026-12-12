/**
 * FleetCredentials - the fleet's shared credentials on this host (trust design 7): standing grants
 * with their holders, sealing a held credential to another holder, and checking and installing one
 * received. A static key is a sensitive provider-instance environment variable (`env:NAME`).
 *
 * @module FleetCredentials
 */
import {
  CredentialScope,
  EnvironmentId,
  FleetError,
  type FleetHostCredential,
  ProviderInstanceId,
  TrimmedNonEmptyString,
  type FleetCredentialBrokerRequest,
  type FleetCredentialBrokerResult,
  type FleetCredentialOfferResult,
  type ProviderInstanceConfig,
} from "@t3tools/contracts";
import { computeDpopJwkThumbprint } from "@t3tools/shared/dpop";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import * as ServerSettings from "../serverSettings.ts";
import {
  credentialFingerprint,
  openSealed,
  sealForHost,
  type SealedAssociatedData,
} from "./fleetCrypto.ts";
import * as FleetHostKeys from "./FleetHostKeys.ts";
import * as FleetLedger from "./FleetLedger.ts";
import * as FleetMembership from "./FleetMembership.ts";
import { vetSettingsChange } from "./fleetSettingsVetting.ts";
import * as FleetStore from "./FleetStore.ts";
import * as FleetTransport from "./FleetTransport.ts";

/** The body of an approved `credential.propagate` (trust design 7.3). */
export const CredentialGrant = Schema.Struct({
  credentialId: TrimmedNonEmptyString.check(Schema.isMaxLength(128)),
  instanceId: ProviderInstanceId,
  methodId: TrimmedNonEmptyString,
  mode: CredentialScope,
  fingerprint: Schema.optionalKey(TrimmedNonEmptyString),
  custodian: Schema.optionalKey(EnvironmentId),
  chatgptAccountId: Schema.optionalKey(TrimmedNonEmptyString),
  replacesLocal: Schema.optionalKey(Schema.Struct({ fingerprint: TrimmedNonEmptyString })),
  /**
   * The owner's tap that shares a sign-in also approves replacing an older key a host holds for
   * the same instance and method, whatever its fingerprint. Never carried into renewals.
   */
  replacesAnyLocal: Schema.optionalKey(Schema.Literal(true)),
  /** The sign-in host, the only one whose renewed key the holders take in its place (7.4 step 5). */
  renewer: Schema.optionalKey(EnvironmentId),
});
export type CredentialGrant = typeof CredentialGrant.Type;

const StandingGrant = Schema.Struct({
  grant: CredentialGrant,
  /** Learned from statements this host verified, never from a holder's own claim. */
  holders: Schema.Array(EnvironmentId),
  /** The `credential.propagate` this grant came from, answered once the credential arrives. */
  approvalId: Schema.optionalKey(Schema.String),
  /** Fingerprints the renewer's keys have replaced since the approval, oldest first. */
  lineage: Schema.optionalKey(Schema.Array(TrimmedNonEmptyString)),
  /**
   * Removed hosts that held this credential, or tokens from it, and keep them (trust design 7.9):
   * the credential stays usable there until it is rotated, so it is reported until a new grant.
   */
  exposedTo: Schema.optionalKey(
    Schema.Array(Schema.Struct({ environmentId: EnvironmentId, since: Schema.String })),
  ),
});
export type StandingGrant = typeof StandingGrant.Type;

type StepResult = FleetLedger.FleetStepResult;

export interface CredentialSummary {
  readonly credential: FleetHostCredential;
  /** Removed hosts that keep this credential or tokens from it, until it is rotated (7.9). */
  readonly exposedTo: ReadonlyArray<{
    readonly environmentId: EnvironmentId;
    readonly since: string;
  }>;
}

const ENV_METHOD = /^env:([A-Za-z_][A-Za-z0-9_]{0,127})$/;
const WAITING = "Waiting for a host that holds the credential to send it.";

const storeFailure = (cause: FleetStore.FleetStoreError) =>
  new FleetError({ reason: "failed", detail: cause.message });

const settingsFailure = (cause: { readonly message: string }) =>
  new FleetError({ reason: "failed", detail: cause.message });

const step = (
  phase: StepResult["phase"],
  detail?: string,
  reason?: StepResult["reason"],
): StepResult => ({
  phase,
  ...(reason === undefined ? {} : { reason }),
  ...(detail === undefined ? {} : { detail }),
});

const LOCKED = step(
  "needs-user",
  "This host's policy manages that credential.",
  "credential-locked-by-policy",
);
const IDENTITY_CHANGED = step(
  "needs-user",
  "This host's keys changed since it was added; add it again to share credentials with it.",
  "identity-changed",
);
const LOCAL_DIFFERS = step(
  "needs-user",
  "This host has a different credential than the approval replaces; approve replacing it again.",
);
const REFUSED = step("failed", "The credential does not match the approved one.");

/** Whether the approval covers replacing the key this host holds now (`local` fingerprint). */
const approvesReplacing = (grant: CredentialGrant, local: string) =>
  grant.replacesAnyLocal === true || grant.replacesLocal?.fingerprint === local;

/**
 * A provider's own store for the methods it shares (Claude setup-token, a Grok key, a Codex
 * brokered binding): read on the host that holds a key, install on one that receives it. Methods it
 * does not handle use the `env:NAME` instance variable. Optional: provider streams supply it.
 */
export class FleetCredentialMethods extends Context.Service<
  FleetCredentialMethods,
  {
    readonly handles: (grant: CredentialGrant) => Effect.Effect<boolean, FleetError>;
    readonly read: (
      grant: CredentialGrant,
    ) => Effect.Effect<Option.Option<Redacted.Redacted<string>>, FleetError>;
    /** `locked` when this host's policy manages the credential. */
    readonly install: (
      grant: CredentialGrant,
      secret: Redacted.Redacted<string>,
    ) => Effect.Effect<"installed" | "locked", FleetError>;
    /** A member of a brokered grant starts asking the custodian the grant names. */
    readonly bindBrokered: (
      grant: CredentialGrant,
    ) => Effect.Effect<"installed" | "locked", FleetError>;
    /**
     * After a credential is installed or bound: checks the agent again on this host. A step is
     * recorded as succeeded only when the agent then reports itself signed in.
     */
    readonly verify?: (
      grant: CredentialGrant,
    ) => Effect.Effect<
      { readonly signedIn: true } | { readonly signedIn: false; readonly reason: string },
      FleetError
    >;
  }
>()("t3/fleet/FleetCredentials/FleetCredentialMethods") {}

/** The custodian's token source for a brokered grant (trust design 7.6): never a refresh token. */
export class FleetBrokerCustodian extends Context.Service<
  FleetBrokerCustodian,
  {
    readonly issue: (input: {
      readonly grant: CredentialGrant;
      readonly requester: EnvironmentId;
      /** `unauthorized`: the provider just rejected the member's token, so refresh it. */
      readonly reason: BrokerReason;
    }) => Effect.Effect<
      { readonly token: Redacted.Redacted<string>; readonly expiresAt?: string | undefined },
      FleetError
    >;
    /** A removed host gets nothing more from this custodian. */
    readonly revoke: (requester: EnvironmentId) => Effect.Effect<void>;
  }
>()("t3/fleet/FleetCredentials/FleetBrokerCustodian") {}

export type BrokerReason = NonNullable<FleetCredentialBrokerRequest["reason"]>;

/**
 * Where the server leaves the provider seams once the provider services exist. The fleet core is
 * built below them, so it looks the seams up here when it needs them, not when it is built.
 */
export interface FleetCredentialSeamValues {
  readonly methods?: FleetCredentialMethods["Service"];
  readonly custodian?: FleetBrokerCustodian["Service"];
}

export class FleetCredentialSeams extends Context.Service<
  FleetCredentialSeams,
  Ref.Ref<FleetCredentialSeamValues>
>()("t3/fleet/FleetCredentials/FleetCredentialSeams") {}

export const layerSeams = Layer.effect(
  FleetCredentialSeams,
  Ref.make<FleetCredentialSeamValues>({}),
);

export class BrokerRefused extends Schema.TaggedError<BrokerRefused>()("BrokerRefused", {
  detail: Schema.String,
}) {}

function variableName(methodId: string): string | undefined {
  return ENV_METHOD.exec(methodId)?.[1];
}

export class FleetCredentials extends Context.Service<
  FleetCredentials,
  {
    readonly grants: Effect.Effect<ReadonlyArray<StandingGrant>, FleetError>;
    /** Applies an approved grant; installs `envelope` when the coordinator sent one. */
    readonly applyGrant: (input: {
      readonly grant: CredentialGrant;
      readonly holders: ReadonlyArray<EnvironmentId>;
      readonly approvalId: string;
      readonly envelope?: string | undefined;
      readonly from?: EnvironmentId | undefined;
    }) => Effect.Effect<StepResult, FleetError>;
    /** A grant a joining host takes from its `host.add`, held with the hosts it joins. */
    readonly adoptGrant: (
      grant: CredentialGrant,
      holders: ReadonlyArray<EnvironmentId>,
    ) => Effect.Effect<void, FleetError>;
    readonly addHolders: (
      credentialIds: ReadonlyArray<string>,
      holders: ReadonlyArray<EnvironmentId>,
    ) => Effect.Effect<void, FleetError>;
    readonly dropHolder: (environmentId: EnvironmentId) => Effect.Effect<void, FleetError>;
    /** The envelope for `target`, when this host holds the credential the approved grant names. */
    readonly sealFor: (
      grant: CredentialGrant,
      target: EnvironmentId,
    ) => Effect.Effect<Option.Option<string>, FleetError>;
    /** `credential.offer` as a recipient: `from` is the caller as the channel established it. */
    readonly receiveOffer: (
      offer: { readonly credentialId: string; readonly envelope: string },
      from: EnvironmentId,
    ) => Effect.Effect<FleetCredentialOfferResult, FleetError>;
    /** Offers every credential this host holds to the other holders; no client needed (7.3). */
    readonly reconcile: Effect.Effect<void, FleetError>;
    /** Offers `target` what this host holds that `target` is a holder of. */
    readonly offerTo: (target: EnvironmentId) => Effect.Effect<void, FleetError>;
    /**
     * The fingerprint of the credential this host holds for `methodId`, as a shared grant names it.
     * None when it holds none. The secret itself never leaves this service.
     */
    readonly localFingerprint: (
      instanceId: ProviderInstanceId,
      methodId: string,
    ) => Effect.Effect<Option.Option<string>, FleetError>;
    /** What this host holds of the fleet's credentials, for its host record; never a secret. */
    readonly summaries: Effect.Effect<ReadonlyArray<CredentialSummary>, FleetError>;
    /**
     * The renewer's provider renewed its key from the approved one: the standing grant advances and
     * the holders are offered the successor (7.4 step 5). A no-op on any other host.
     */
    readonly renewed: (input: {
      readonly instanceId: ProviderInstanceId;
      readonly methodId: string;
      readonly predecessorFingerprint: string;
    }) => Effect.Effect<void, FleetError>;
    /** `credential.broker` as the custodian: a token sealed to a holder of the grant. */
    readonly serveBroker: (
      request: FleetCredentialBrokerRequest,
      from: EnvironmentId,
    ) => Effect.Effect<FleetCredentialBrokerResult, FleetError | BrokerRefused>;
    /** As a member: a token from the custodian this host's own grant names, checked and opened. */
    readonly fetchBrokered: (
      credentialId: string,
      reason?: BrokerReason,
    ) => Effect.Effect<
      { readonly token: Redacted.Redacted<string>; readonly expiresAt?: string | undefined },
      FleetError | BrokerRefused
    >;
  }
>()("t3/fleet/FleetCredentials") {}

export const make = Effect.gen(function* () {
  const store = yield* FleetStore.FleetStore;
  const settings = yield* ServerSettings.ServerSettingsService;
  const managedPolicy = yield* ManagedPolicy.ManagedPolicy;
  const environment = yield* ServerEnvironment.ServerEnvironment;
  const membership = yield* FleetMembership.FleetMembership;
  const hostKeys = yield* FleetHostKeys.FleetHostKeys;
  const ledger = yield* FleetLedger.FleetLedger;
  const transport = yield* FleetTransport.FleetTransport;
  const installs = yield* Semaphore.make(1);
  const staticMethods = yield* Effect.serviceOption(FleetCredentialMethods);
  const staticCustodian = yield* Effect.serviceOption(FleetBrokerCustodian);
  const seams = yield* Effect.serviceOption(FleetCredentialSeams);
  const relayed = seams.pipe(
    Option.match({
      onNone: () => Effect.succeed<FleetCredentialSeamValues>({}),
      onSome: (ref) => Ref.get(ref),
    }),
  );
  const currentMethods = Option.isSome(staticMethods)
    ? Effect.succeed(staticMethods)
    : Effect.map(relayed, (value) => Option.fromNullishOr(value.methods));
  const currentCustodian = Option.isSome(staticCustodian)
    ? Effect.succeed(staticCustodian)
    : Effect.map(relayed, (value) => Option.fromNullishOr(value.custodian));
  const providerMethod = Effect.fn("FleetCredentials.providerMethod")(function* (
    grant: CredentialGrant,
  ) {
    const methods = yield* currentMethods;
    if (Option.isNone(methods)) return Option.none<FleetCredentialMethods["Service"]>();
    return (yield* methods.value.handles(grant)) ? methods : Option.none();
  });

  const grants = store.list("grants", StandingGrant).pipe(Effect.mapError(storeFailure));

  const standing = Effect.fn("FleetCredentials.standing")(function* (credentialId: string) {
    return yield* store
      .read("grants", credentialId, StandingGrant)
      .pipe(Effect.mapError(storeFailure));
  });

  const write = Effect.fn("FleetCredentials.write")(function* (value: StandingGrant) {
    yield* store
      .write("grants", value.grant.credentialId, StandingGrant, value)
      .pipe(Effect.mapError(storeFailure));
  });

  const adoptGrant = Effect.fn("FleetCredentials.adoptGrant")(function* (
    grant: CredentialGrant,
    holders: ReadonlyArray<EnvironmentId>,
  ) {
    yield* write({ grant, holders: [...new Set(holders)] });
  });

  const addHolders = Effect.fn("FleetCredentials.addHolders")(function* (
    credentialIds: ReadonlyArray<string>,
    holders: ReadonlyArray<EnvironmentId>,
  ) {
    for (const credentialId of credentialIds) {
      const current = yield* standing(credentialId);
      if (Option.isNone(current)) continue;
      yield* write({
        ...current.value,
        holders: [...new Set([...current.value.holders, ...holders])],
      });
    }
  });

  const dropHolder = Effect.fn("FleetCredentials.dropHolder")(function* (
    environmentId: EnvironmentId,
  ) {
    const custodian = yield* currentCustodian;
    if (Option.isSome(custodian)) yield* custodian.value.revoke(environmentId);
    const self = yield* environment.getEnvironmentId;
    const since = DateTime.formatIso(yield* DateTime.now);
    for (const entry of yield* grants) {
      if (!entry.holders.includes(environmentId)) continue;
      // A removed host keeps what it held: a key, or brokered tokens until they expire (7.9).
      const exposed =
        environmentId === self ||
        (entry.exposedTo ?? []).some((e) => e.environmentId === environmentId)
          ? entry.exposedTo
          : [...(entry.exposedTo ?? []), { environmentId, since }];
      yield* write({
        ...entry,
        holders: entry.holders.filter((id) => id !== environmentId),
        ...(exposed === undefined ? {} : { exposedTo: exposed }),
      });
    }
  });

  const instanceOf = Effect.fn("FleetCredentials.instanceOf")(function* (
    instanceId: ProviderInstanceId,
  ) {
    const current = yield* settings.getSettings.pipe(Effect.mapError(settingsFailure));
    return current.providerInstances[instanceId];
  });

  /** This host's copy of the credential the grant names, trimmed, if it holds one. */
  const localValue = Effect.fn("FleetCredentials.localValue")(function* (grant: CredentialGrant) {
    const provider = yield* providerMethod(grant);
    if (Option.isSome(provider)) {
      const held = yield* provider.value.read(grant);
      return Option.flatMap(held, (secret) => {
        const value = Redacted.value(secret).trim();
        return value.length > 0 ? Option.some(value) : Option.none<string>();
      });
    }
    const name = variableName(grant.methodId);
    if (name === undefined) return Option.none<string>();
    const instance = yield* instanceOf(grant.instanceId);
    const value = instance?.environment?.find((variable) => variable.name === name)?.value;
    return typeof value === "string" && value.trim().length > 0
      ? Option.some(value.trim())
      : Option.none<string>();
  });

  /** A step that reports success only once the agent here says it is signed in (re-probed). */
  const verifyAfterApply = Effect.fn("FleetCredentials.verifyAfterApply")(function* (
    grant: CredentialGrant,
    applied: StepResult,
  ) {
    if (applied.phase !== "succeeded") return applied;
    const methods = yield* currentMethods;
    const verify = Option.isSome(methods) ? methods.value.verify : undefined;
    if (verify === undefined) return applied;
    const checked = yield* verify(grant);
    return checked.signedIn
      ? applied
      : step(
          "needs-user",
          `The sign-in was installed, but the agent here is not signed in: ${checked.reason}`,
        );
  });

  const install = Effect.fn("FleetCredentials.install")(function* (
    grant: CredentialGrant,
    secret: string,
  ) {
    return yield* verifyAfterApply(grant, yield* installUnverified(grant, secret));
  });

  const installUnverified = Effect.fn("FleetCredentials.installUnverified")(function* (
    grant: CredentialGrant,
    secret: string,
  ) {
    const name = variableName(grant.methodId);
    const provider = yield* providerMethod(grant);
    if (name === undefined && Option.isNone(provider)) {
      return step("skipped", "This host cannot install that kind of credential yet.");
    }
    return yield* installs.withPermits(1)(
      Effect.gen(function* () {
        const existing = yield* localValue(grant);
        if (Option.isSome(existing)) {
          const local = credentialFingerprint(grant.methodId, existing.value);
          // Already installed: a repeated offer never restarts the provider (7.3).
          if (local === grant.fingerprint) return step("succeeded");
          if (!approvesReplacing(grant, local)) return LOCAL_DIFFERS;
        }
        if (Option.isSome(provider)) {
          // A provider that refuses the credential says why (Google rejecting a copied sign-in,
          // say); that sentence is the step's detail, not a generic transport failure.
          const installed = yield* provider.value
            .install(grant, Redacted.make(secret))
            .pipe(
              Effect.catch((error) =>
                error.reason === "failed" ? Effect.succeed(error.detail) : Effect.fail(error),
              ),
            );
          if (installed !== "installed" && installed !== "locked") return step("failed", installed);
          return installed === "locked" ? LOCKED : step("succeeded");
        }
        if (name === undefined)
          return step("skipped", "This host cannot install that kind of credential yet.");
        const instance = yield* instanceOf(grant.instanceId);
        const base: ProviderInstanceConfig = instance ?? {
          driver: grant.instanceId as unknown as ProviderInstanceConfig["driver"],
        };
        const mutation = {
          operation: "upsert" as const,
          instanceId: grant.instanceId,
          instance: {
            ...base,
            environment: [
              ...(base.environment ?? []).filter((variable) => variable.name !== name),
              { name, value: secret, sensitive: true },
            ],
          },
        };
        const current = yield* settings.getSettings.pipe(Effect.mapError(settingsFailure));
        const vetting = vetSettingsChange({
          policy: managedPolicy,
          current,
          patch: {},
          providerInstanceMutation: mutation,
        });
        if (vetting._tag === "Refused") return LOCKED;
        return yield* settings.updateProviderInstance(mutation).pipe(
          Effect.as(step("succeeded")),
          Effect.catchTags({
            ServerSettingsError: (error) =>
              error.operation === "write-managed-setting" ||
              error.operation === "use-disallowed-provider"
                ? Effect.succeed(LOCKED)
                : Effect.fail(settingsFailure(error)),
          }),
        );
      }),
    );
  });

  const pins = Effect.fn("FleetCredentials.pins")(function* () {
    const members = yield* membership.members;
    const byId = new Map(
      members.map((member) => [member.environmentId, computeDpopJwkThumbprint(member.signing)]),
    );
    return (environmentId: string) => byId.get(environmentId as EnvironmentId);
  });

  /** Checks an envelope against the standing grant and installs it (7.2 steps 1-4, 7.3). */
  /**
   * A renewed key from the grant's renewer: taken only by a holder whose current key, or standing
   * grant, is one the renewer says it succeeds; the standing grant then advances (7.4 step 5).
   */
  const receiveSuccessor = Effect.fn("FleetCredentials.receiveSuccessor")(function* (
    entry: StandingGrant,
    ad: SealedAssociatedData,
    sender: EnvironmentId,
    from: EnvironmentId | undefined,
    secret: string,
  ) {
    const self = yield* environment.getEnvironmentId;
    const grant = entry.grant;
    const lineage = ad.lineage ?? [];
    if (
      grant.renewer === undefined ||
      sender !== grant.renewer ||
      (from !== undefined && sender !== from) ||
      ad.purpose !== "credential" ||
      ad.credentialId !== grant.credentialId ||
      ad.fingerprint === undefined ||
      grant.fingerprint === undefined ||
      !lineage.includes(grant.fingerprint) ||
      !entry.holders.includes(sender) ||
      !entry.holders.includes(self) ||
      credentialFingerprint(grant.methodId, secret) !== ad.fingerprint
    ) {
      return REFUSED;
    }
    const local = Option.map(yield* localValue(grant), (value) =>
      credentialFingerprint(grant.methodId, value),
    );
    // A key this host signed in with itself is never replaced by a renewal.
    if (Option.isSome(local) && local.value !== ad.fingerprint && !lineage.includes(local.value)) {
      return LOCAL_DIFFERS;
    }
    // A renewal replaces only the lineage's own keys, never a host's own sign-in.
    const { replacesAnyLocal: _replacesAnyLocal, ...renewed } = grant;
    const successor: CredentialGrant = { ...renewed, fingerprint: ad.fingerprint };
    const result = yield* install(
      Option.isSome(local) && local.value !== ad.fingerprint
        ? { ...successor, replacesLocal: { fingerprint: local.value } }
        : successor,
      secret,
    );
    if (result.phase === "succeeded") {
      yield* write({ ...entry, grant: successor, lineage: [...lineage] });
    }
    return result;
  });

  const receive = Effect.fn("FleetCredentials.receive")(function* (
    entry: StandingGrant,
    envelope: string,
    from: EnvironmentId | undefined,
  ) {
    const self = yield* environment.getEnvironmentId;
    const opened = openSealed({
      envelope,
      self,
      pinnedSigningThumbprint: yield* pins(),
      recipientSealingKey: hostKeys.keys.sealing,
    });
    if (!opened.ok) return opened.reason === "undecryptable" ? IDENTITY_CHANGED : REFUSED;
    const { associatedData: ad, plaintext } = opened;
    const sender = ad.from as EnvironmentId;
    const grant = entry.grant;
    if (grant.fingerprint !== undefined && ad.fingerprint !== grant.fingerprint) {
      const secret = plaintext.toString("utf8").trim();
      plaintext.fill(0);
      return yield* receiveSuccessor(entry, ad, sender, from, secret);
    }
    if (
      (from !== undefined && sender !== from) ||
      ad.purpose !== "credential" ||
      ad.credentialId !== grant.credentialId ||
      grant.fingerprint === undefined ||
      ad.fingerprint !== grant.fingerprint ||
      !entry.holders.includes(sender) ||
      !entry.holders.includes(self)
    ) {
      return REFUSED;
    }
    const secret = plaintext.toString("utf8").trim();
    plaintext.fill(0);
    if (credentialFingerprint(grant.methodId, secret) !== grant.fingerprint) return REFUSED;
    return yield* install(grant, secret);
  });

  const applyGrant = Effect.fn("FleetCredentials.applyGrant")(function* (input: {
    readonly grant: CredentialGrant;
    readonly holders: ReadonlyArray<EnvironmentId>;
    readonly approvalId: string;
    readonly envelope?: string | undefined;
    readonly from?: EnvironmentId | undefined;
  }) {
    const { grant } = input;
    const entry: StandingGrant = {
      grant,
      holders: [...new Set(input.holders)],
      approvalId: input.approvalId,
    };
    if (grant.renewer !== undefined && !input.holders.includes(grant.renewer)) {
      return step("failed", "A grant's renewer is one of its hosts.");
    }
    if (grant.mode === "fleet-brokered") {
      if (grant.custodian === undefined) {
        return step("failed", "A brokered grant names its custodian.");
      }
      yield* write(entry);
      const self = yield* environment.getEnvironmentId;
      const methods = yield* currentMethods;
      if (grant.custodian === self) return step("succeeded");
      // Never report a share applied before this host's agents can take it.
      if (Option.isNone(methods)) {
        return step("failed", "This host's agents were still starting. Share the sign-in again.");
      }
      const bound = yield* methods.value.bindBrokered(grant);
      return bound === "locked" ? LOCKED : yield* verifyAfterApply(grant, step("succeeded"));
    }
    if (grant.mode !== "fleet-replicable") {
      yield* write(entry);
      return step("succeeded");
    }
    if (
      grant.fingerprint === undefined ||
      (variableName(grant.methodId) === undefined && Option.isNone(yield* providerMethod(grant)))
    ) {
      return step("failed", "A shared key's grant names its fingerprint and variable.");
    }
    const local = yield* localValue(grant);
    const localFingerprint = Option.map(local, (value) =>
      credentialFingerprint(grant.methodId, value),
    );
    // A share from the host that holds the sign-in is an owner-approved replacement of the
    // previously shared copy: the local value's fingerprint is the standing grant's, and the
    // approval names a new one. No standing grant is a first install. A leftover local value
    // then still needs replacesLocal or replacesAnyLocal, which is what the share tap sends,
    // and the grant that install writes is the previously shared copy for the next share.
    // A value this host signed in with itself (neither the new fingerprint nor the standing
    // grant's) still needs that approval. The stored grant keeps the approval's fingerprint
    // and appends the old one to the lineage. replacesLocal is recorded only so a later offer of
    // that same approval can install; it names the previous fingerprint and nothing else.
    if (Option.isSome(localFingerprint) && localFingerprint.value !== grant.fingerprint) {
      const prior = yield* standing(grant.credentialId);
      if (Option.isSome(prior) && prior.value.grant.fingerprint === localFingerprint.value) {
        const previous = localFingerprint.value;
        const lineage = [...(prior.value.lineage ?? []), previous];
        const installing: StandingGrant = {
          ...entry,
          grant: { ...grant, replacesLocal: { fingerprint: previous } },
          lineage,
        };
        if (input.envelope === undefined) {
          yield* write(installing);
          return step("pending", WAITING);
        }
        const installed = yield* receive(installing, input.envelope, input.from);
        if (installed.phase === "succeeded") yield* write(installing);
        return installed;
      }
      if (!approvesReplacing(grant, localFingerprint.value)) return LOCAL_DIFFERS;
    }
    yield* write(entry);
    if (Option.isSome(localFingerprint) && localFingerprint.value === grant.fingerprint) {
      return step("succeeded");
    }
    if (input.envelope === undefined) return step("pending", WAITING);
    return yield* receive(entry, input.envelope, input.from);
  });

  const sealFor = Effect.fn("FleetCredentials.sealFor")(function* (
    grant: CredentialGrant,
    target: EnvironmentId,
    lineage?: ReadonlyArray<string>,
  ) {
    const self = yield* environment.getEnvironmentId;
    if (grant.mode !== "fleet-replicable" || grant.fingerprint === undefined || target === self) {
      return Option.none<string>();
    }
    const value = yield* localValue(grant);
    if (Option.isNone(value)) return Option.none<string>();
    if (credentialFingerprint(grant.methodId, value.value) !== grant.fingerprint) {
      return Option.none<string>();
    }
    // Sealed only to the key this host pinned; a re-keyed host cannot open it (4.4).
    const recipient = yield* membership.member(target);
    if (Option.isNone(recipient)) return Option.none<string>();
    return Option.some(
      sealForHost({
        senderSigningKey: hostKeys.keys.signing,
        recipientSealingKey: recipient.value.sealing,
        associatedData: {
          v: 1,
          from: self,
          to: target,
          purpose: "credential",
          credentialId: grant.credentialId,
          fingerprint: grant.fingerprint,
          // Only the renewer vouches for a renewed key's predecessors.
          ...(grant.renewer === self && lineage !== undefined && lineage.length > 0
            ? { lineage: [...lineage] }
            : {}),
        },
        plaintext: Buffer.from(value.value, "utf8"),
      }),
    );
  });

  const receiveOffer = Effect.fn("FleetCredentials.receiveOffer")(function* (
    offer: { readonly credentialId: string; readonly envelope: string },
    from: EnvironmentId,
  ) {
    const entry = yield* standing(offer.credentialId);
    if (Option.isNone(entry)) return { accepted: false } satisfies FleetCredentialOfferResult;
    const result = yield* receive(entry.value, offer.envelope, from);
    if (result.phase !== "succeeded") {
      return {
        accepted: false,
        ...(result.reason === undefined ? {} : { reason: result.reason }),
      } satisfies FleetCredentialOfferResult;
    }
    const approvalId = entry.value.approvalId;
    if (approvalId !== undefined) {
      yield* ledger.exclusive(
        Effect.gen(function* () {
          const done = yield* ledger.applied(approvalId);
          if (Option.isNone(done)) yield* ledger.recordApplied(approvalId, step("succeeded"));
        }),
      );
    }
    return { accepted: true } satisfies FleetCredentialOfferResult;
  });

  const offerTo = Effect.fn("FleetCredentials.offerTo")(function* (target: EnvironmentId) {
    const self = yield* environment.getEnvironmentId;
    for (const entry of yield* grants) {
      if (!entry.holders.includes(self) || !entry.holders.includes(target)) continue;
      const envelope = yield* sealFor(entry.grant, target, entry.lineage);
      if (Option.isNone(envelope)) continue;
      yield* transport
        .offer(target, { credentialId: entry.grant.credentialId, envelope: envelope.value })
        .pipe(Effect.ignore({ log: true }));
    }
  });

  const reconcile = Effect.gen(function* () {
    const holders = new Set((yield* grants).flatMap((entry) => entry.holders));
    for (const holder of holders) yield* offerTo(holder);
  }).pipe(Effect.withSpan("FleetCredentials.reconcile"));

  const renewed = Effect.fn("FleetCredentials.renewed")(function* (input: {
    readonly instanceId: ProviderInstanceId;
    readonly methodId: string;
    readonly predecessorFingerprint: string;
  }) {
    const self = yield* environment.getEnvironmentId;
    let advanced = false;
    for (const entry of yield* grants) {
      const grant = entry.grant;
      if (
        grant.renewer !== self ||
        grant.instanceId !== input.instanceId ||
        grant.methodId !== input.methodId ||
        grant.fingerprint !== input.predecessorFingerprint
      ) {
        continue;
      }
      const value = yield* localValue(grant);
      if (Option.isNone(value)) continue;
      const fingerprint = credentialFingerprint(grant.methodId, value.value);
      if (fingerprint === input.predecessorFingerprint) continue;
      yield* write({
        ...entry,
        grant: { ...grant, fingerprint },
        lineage: [...(entry.lineage ?? []), input.predecessorFingerprint],
      });
      advanced = true;
    }
    if (advanced) yield* reconcile;
  });

  const summaries = Effect.gen(function* () {
    const self = yield* environment.getEnvironmentId;
    const out: Array<CredentialSummary> = [];
    for (const entry of yield* grants) {
      if (!entry.holders.includes(self)) continue;
      const { grant } = entry;
      // The fingerprint this host holds, so holders see who still needs the credential (7.3).
      const held =
        grant.mode === "fleet-replicable"
          ? Option.map(yield* localValue(grant), (value) =>
              credentialFingerprint(grant.methodId, value),
            )
          : Option.none<string>();
      out.push({
        credential: {
          credentialId: grant.credentialId,
          mode: grant.mode,
          ...(Option.isSome(held) ? { fingerprint: held.value } : {}),
          ...(grant.custodian === undefined ? {} : { custodian: grant.custodian }),
          ...(grant.chatgptAccountId === undefined
            ? {}
            : { chatgptAccountId: grant.chatgptAccountId }),
        },
        exposedTo: entry.exposedTo ?? [],
      });
    }
    // Stable order for records: the store lists documents by hashed name.
    return out.toSorted((a, b) =>
      a.credential.credentialId.localeCompare(b.credential.credentialId),
    );
  }).pipe(Effect.withSpan("FleetCredentials.summaries"));

  const refuseBroker = (detail: string) => Effect.fail(new BrokerRefused({ detail }));

  const serveBroker = Effect.fn("FleetCredentials.serveBroker")(function* (
    request: FleetCredentialBrokerRequest,
    from: EnvironmentId,
  ) {
    const self = yield* environment.getEnvironmentId;
    const entry = yield* standing(request.credentialId);
    if (Option.isNone(entry)) return yield* refuseBroker("This host holds no such grant.");
    const { grant, holders } = entry.value;
    if (grant.mode !== "fleet-brokered" || grant.custodian !== self) {
      return yield* refuseBroker("This host is not that credential's custodian.");
    }
    // A removed host is no holder, so it gets no fresh token (7.6).
    if (!holders.includes(from) || from === self) {
      return yield* refuseBroker("The caller does not hold that grant.");
    }
    if (request.instanceId !== grant.instanceId) {
      return yield* refuseBroker("The grant is for another provider instance.");
    }
    const custodian = yield* currentCustodian;
    if (Option.isNone(custodian)) return yield* refuseBroker("This host cannot issue tokens yet.");
    const member = yield* membership.member(from);
    if (Option.isNone(member)) return yield* refuseBroker("The caller is not pinned here.");
    const issued = yield* custodian.value.issue({
      grant,
      requester: from,
      reason: request.reason ?? "initial",
    });
    const envelope = sealForHost({
      senderSigningKey: hostKeys.keys.signing,
      recipientSealingKey: member.value.sealing,
      associatedData: {
        v: 1,
        from: self,
        to: from,
        purpose: "broker-token",
        credentialId: grant.credentialId,
      },
      plaintext: Buffer.from(Redacted.value(issued.token), "utf8"),
    });
    return {
      envelope,
      ...(issued.expiresAt === undefined ? {} : { expiresAt: issued.expiresAt }),
    } as FleetCredentialBrokerResult;
  });

  const fetchBrokered = Effect.fn("FleetCredentials.fetchBrokered")(function* (
    credentialId: string,
    reason: BrokerReason = "initial",
  ) {
    const self = yield* environment.getEnvironmentId;
    const entry = yield* standing(credentialId);
    if (Option.isNone(entry)) return yield* refuseBroker("This host holds no such grant.");
    const { grant } = entry.value;
    // Only the custodian named in this host's own grant is asked, and only its answer opens.
    if (grant.mode !== "fleet-brokered" || grant.custodian === undefined) {
      return yield* refuseBroker("That credential is not brokered.");
    }
    const answer = yield* transport.broker(grant.custodian, {
      credentialId: grant.credentialId,
      instanceId: grant.instanceId,
      reason,
    });
    const opened = openSealed({
      envelope: answer.envelope,
      self,
      pinnedSigningThumbprint: yield* pins(),
      recipientSealingKey: hostKeys.keys.sealing,
    });
    if (
      !opened.ok ||
      opened.associatedData.from !== grant.custodian ||
      opened.associatedData.purpose !== "broker-token" ||
      opened.associatedData.credentialId !== grant.credentialId
    ) {
      return yield* refuseBroker("The custodian's answer did not verify.");
    }
    const token = Redacted.make(opened.plaintext.toString("utf8"));
    opened.plaintext.fill(0);
    return { token, ...(answer.expiresAt === undefined ? {} : { expiresAt: answer.expiresAt }) };
  });

  const localFingerprint = Effect.fn("FleetCredentials.localFingerprint")(function* (
    instanceId: ProviderInstanceId,
    methodId: string,
  ) {
    const probe: CredentialGrant = {
      credentialId: `local-${instanceId}`.slice(0, 128),
      instanceId,
      methodId,
      mode: "fleet-replicable",
    };
    return Option.map(yield* localValue(probe), (value) => credentialFingerprint(methodId, value));
  });

  return FleetCredentials.of({
    localFingerprint,
    summaries,
    renewed,
    serveBroker,
    fetchBrokered,
    grants,
    applyGrant,
    adoptGrant,
    addHolders,
    dropHolder,
    sealFor,
    receiveOffer,
    reconcile,
    offerTo,
  });
});

export const layer = Layer.effect(FleetCredentials, make);
