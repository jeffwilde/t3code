/**
 * FleetDelivery - a host's side of a fleet change: it checks the owner's approval itself, applies each
 * operation once with the newest change to each object winning, and acts only through its own services
 * (trust design 5.3). In automatic mode it also takes a member's proposal of an eligible kind (5.4).
 */
import {
  AuthAccessWriteScope,
  ChangePolicy,
  defaultInstanceIdForDriver,
  EnvironmentId,
  FleetError,
  ProviderDriverKind,
  ProviderInstanceConfig,
  ProviderInstanceId,
  ProviderInstanceMutation,
  ServerSettingsPatch,
  ServerSettingsPerHostKey,
  TrimmedNonEmptyString,
  type FleetOperationHostReason,
  type FleetOperationKind,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as InstallationService from "../installation/InstallationService.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as FleetApprovals from "./FleetApprovals.ts";
import type { FleetApprovalPayload } from "./fleetApproval.ts";
import * as FleetChangePolicyStore from "./FleetChangePolicyStore.ts";
import { CredentialGrant } from "./FleetCredentials.ts";
import * as FleetCredentials from "./FleetCredentials.ts";
import { asksBeforeApplying } from "./fleetChangePolicy.ts";
import * as FleetLedger from "./FleetLedger.ts";
import * as FleetMembership from "./FleetMembership.ts";

/** Kinds a member may propose without a per-change approval, when this host's policy says so. */
export const AUTOMATIC_ELIGIBLE: ReadonlySet<string> = new Set<FleetOperationKind>([
  "agent.enable",
  "agent.disable",
  "agent.configure",
  "settings.change",
  "route.setup",
]);

/** One delivery: an owner approval, or a member's proposal under the owner's standing approval. */
export type FleetDeliveryInput =
  | {
      readonly _tag: "approval";
      readonly approval: string;
      readonly envelope?: string | undefined;
      /** The coordinator as the channel established it; absent when this host coordinates. */
      readonly from?: EnvironmentId | undefined;
    }
  | {
      readonly _tag: "proposal";
      readonly payload: FleetApprovalPayload;
      readonly from: EnvironmentId;
    };

export const AgentEnableBody = Schema.Struct({
  driver: ProviderDriverKind,
  instanceId: Schema.optionalKey(ProviderInstanceId),
  instance: Schema.optionalKey(ProviderInstanceConfig),
});
const AgentDisableBody = Schema.Struct({ instanceId: ProviderInstanceId });
/**
 * The instance with `routeId` as its default for new chats; the plan is the default when none is
 * set. The first change records what older chats that named no route were spending, so they keep it.
 */
export function withDefaultRoute<
  T extends { readonly defaultRouteId?: string; readonly unstampedRouteId?: string },
>(instance: T, routeId: string): T {
  const { defaultRouteId: previous, ...rest } = instance;
  const unstamped = instance.unstampedRouteId ?? previous ?? "plan";
  const kept = { ...rest, unstampedRouteId: unstamped };
  return (routeId === "plan" ? kept : { ...kept, defaultRouteId: routeId }) as T;
}

const RouteSetupBody = Schema.Struct({
  instanceId: ProviderInstanceId,
  routeId: TrimmedNonEmptyString,
  makeDefault: Schema.optionalKey(Schema.Boolean),
});
const AgentConfigureBody = Schema.Struct({
  instanceId: ProviderInstanceId,
  instance: ProviderInstanceConfig,
});
export const SettingsChangeBody = Schema.Struct({
  patch: ServerSettingsPatch,
  providerInstanceMutation: Schema.optionalKey(ProviderInstanceMutation),
});
export { CredentialGrant };

/** The added hosts, and for them the members they join and the grants they hold (trust design 4.2). */
export const HostAddBody = Schema.Struct({
  hosts: Schema.Array(FleetMembership.FleetHostIdentity).check(Schema.isMinLength(1)),
  newHost: Schema.optionalKey(
    Schema.Struct({
      members: Schema.Array(FleetMembership.FleetHostIdentity),
      grants: Schema.Array(CredentialGrant),
    }),
  ),
});
const HostRemoveBody = Schema.Struct({ environmentId: EnvironmentId });
const PolicyChangeBody = Schema.Struct({ policy: ChangePolicy });

const decodeAgentEnable = Schema.decodeUnknownEffect(AgentEnableBody);
const decodeAgentDisable = Schema.decodeUnknownEffect(AgentDisableBody);
const decodeAgentConfigure = Schema.decodeUnknownEffect(AgentConfigureBody);
const decodeRouteSetup = Schema.decodeUnknownEffect(RouteSetupBody);
const decodeSettingsChange = Schema.decodeUnknownEffect(SettingsChangeBody);
const decodeHostAdd = Schema.decodeUnknownEffect(HostAddBody);
const decodeHostRemove = Schema.decodeUnknownEffect(HostRemoveBody);
const decodePolicyChange = Schema.decodeUnknownEffect(PolicyChangeBody);
const decodeGrant = Schema.decodeUnknownEffect(CredentialGrant);
const optionalGrant = Schema.decodeUnknownOption(CredentialGrant);
const optionalSettingsChange = Schema.decodeUnknownOption(SettingsChangeBody);
const optionalAgentEnable = Schema.decodeUnknownOption(AgentEnableBody);
const optionalAgentDisable = Schema.decodeUnknownOption(AgentDisableBody);
const optionalHostAdd = Schema.decodeUnknownOption(HostAddBody);
const optionalHostRemove = Schema.decodeUnknownOption(HostRemoveBody);
const optionalPolicyChange = Schema.decodeUnknownOption(PolicyChangeBody);

const isPerHostKey = Schema.is(ServerSettingsPerHostKey);

type StepResult = FleetLedger.FleetStepResult;

const answer = (
  phase: StepResult["phase"],
  detail?: string,
  reason?: FleetOperationHostReason,
): StepResult => ({
  phase,
  ...(reason === undefined ? {} : { reason }),
  ...(detail === undefined ? {} : { detail }),
});

const NOT_YET = "This host does not apply that kind of change yet.";

/** What a change touches, for the newer-wins order; None when the body does not decode. */
export function objectKeys(payload: FleetApprovalPayload): Option.Option<ReadonlyArray<string>> {
  switch (payload.kind) {
    case "settings.change":
      return optionalSettingsChange(payload.body).pipe(
        Option.map((body) => [
          ...Object.entries(body.patch)
            .filter(([, value]) => value !== undefined)
            .map(([key]) => `settings:${key}`),
          ...(body.providerInstanceMutation === undefined
            ? []
            : [`provider-instance:${body.providerInstanceMutation.instanceId}`]),
        ]),
      );
    case "agent.enable":
      return optionalAgentEnable(payload.body).pipe(
        Option.map((body) => [
          `provider-instance:${body.instanceId ?? defaultInstanceIdForDriver(body.driver)}`,
        ]),
      );
    case "agent.disable":
    case "agent.configure":
    case "route.setup":
      return optionalAgentDisable(payload.body).pipe(
        Option.map((body) => [`provider-instance:${body.instanceId}`]),
      );
    case "host.add":
      return optionalHostAdd(payload.body).pipe(
        Option.map((body) => body.hosts.map((host) => `member:${host.environmentId}`)),
      );
    case "host.remove":
      return optionalHostRemove(payload.body).pipe(
        Option.map((body) => [`member:${body.environmentId}`]),
      );
    case "policy.change":
      return optionalPolicyChange(payload.body).pipe(Option.map(() => ["change-policy"]));
    case "credential.propagate":
      return optionalGrant(payload.body).pipe(
        Option.map((grant) => [`credential:${grant.credentialId}`]),
      );
    default:
      return Option.none();
  }
}

export class FleetDelivery extends Context.Service<
  FleetDelivery,
  {
    readonly deliver: (input: FleetDeliveryInput) => Effect.Effect<StepResult, FleetError>;
  }
>()("t3/fleet/FleetDelivery") {}

export const make = Effect.gen(function* () {
  const environment = yield* ServerEnvironment.ServerEnvironment;
  const approvals = yield* FleetApprovals.FleetApprovals;
  const ledger = yield* FleetLedger.FleetLedger;
  const membership = yield* FleetMembership.FleetMembership;
  const settings = yield* ServerSettings.ServerSettingsService;
  const installation = yield* InstallationService.InstallationService;
  const policies = yield* FleetChangePolicyStore.FleetChangePolicyStore;
  const credentials = yield* FleetCredentials.FleetCredentials;

  const upsertInstance = Effect.fn("FleetDelivery.upsertInstance")(function* (
    instanceId: ProviderInstanceId,
    change: (existing: ProviderInstanceConfig | undefined) => ProviderInstanceConfig,
  ) {
    const current = yield* settings.getSettings;
    yield* settings.updateProviderInstance({
      operation: "upsert",
      instanceId,
      instance: change(current.providerInstances[instanceId]),
    });
  });

  /** Applies the change's live objects; settings errors come back as typed failures. */
  const apply = Effect.fn("FleetDelivery.apply")(function* (
    payload: FleetApprovalPayload,
    live: ReadonlyArray<string>,
    approver: string | undefined,
    input: FleetDeliveryInput,
  ) {
    const self = yield* environment.getEnvironmentId;
    switch (payload.kind) {
      case "settings.change": {
        const body = yield* decodeSettingsChange(payload.body);
        const keys = new Set(live);
        const patch = Object.fromEntries(
          Object.entries(body.patch).filter(([key]) => keys.has(`settings:${key}`)),
        ) as ServerSettingsPatch;
        if (Object.keys(patch).some(isPerHostKey) && payload.targets.length !== 1) {
          return answer("failed", "A per-host setting changes on one host at a time.");
        }
        const mutation = body.providerInstanceMutation;
        if (mutation !== undefined && keys.has(`provider-instance:${mutation.instanceId}`)) {
          yield* settings.updateProviderInstance(mutation, patch);
        } else {
          yield* settings.updateSettings(patch);
        }
        return answer("succeeded");
      }
      case "agent.enable": {
        const body = yield* decodeAgentEnable(payload.body);
        yield* upsertInstance(
          body.instanceId ?? defaultInstanceIdForDriver(body.driver),
          (existing) => ({
            ...(existing ?? { driver: body.driver }),
            ...body.instance,
            enabled: true,
          }),
        );
        return answer("succeeded");
      }
      case "agent.disable": {
        const body = yield* decodeAgentDisable(payload.body);
        yield* upsertInstance(body.instanceId, (existing) => ({
          ...(existing ?? { driver: ProviderDriverKind.make(body.instanceId) }),
          enabled: false,
        }));
        return answer("succeeded");
      }
      case "agent.configure": {
        const body = yield* decodeAgentConfigure(payload.body);
        yield* upsertInstance(body.instanceId, () => body.instance);
        return answer("succeeded");
      }
      case "route.setup": {
        const body = yield* decodeRouteSetup(payload.body);
        // A route's key arrives through its sign-in and the fleet's sharing; here only the choice.
        if (body.makeDefault !== true)
          return answer("skipped", "Set this route up with its sign-in.");
        const current = (yield* settings.getSettings).providerInstances[body.instanceId];
        if (current === undefined) return answer("failed", "This host does not run that agent.");
        yield* upsertInstance(body.instanceId, () => withDefaultRoute(current, body.routeId));
        return answer("succeeded");
      }
      case "host.add": {
        const body = yield* decodeHostAdd(payload.body);
        const addedAt = DateTime.formatIso(yield* DateTime.now);
        const pin = (
          identity: FleetMembership.FleetHostIdentity,
        ): FleetMembership.PinnedMember => ({
          ...identity,
          addedAt,
          ...(approver === undefined ? {} : { addedBy: { approver } }),
        });
        if (body.hosts.some((host) => host.environmentId === self)) {
          // A joining host pins every host the statement names; addresses come only from statements.
          // It keeps members an earlier approval pinned, so vouching for the hosts a client reaches
          // never drops one that was down at the time.
          const joined = new Map(
            [...(body.newHost?.members ?? []), ...body.hosts].map((host) => [
              host.environmentId,
              pin(host),
            ]),
          );
          yield* membership.add([...joined.values()]);
          for (const grant of body.newHost?.grants ?? []) {
            yield* credentials.adoptGrant(grant, [...joined.keys()]);
          }
        } else {
          // Each existing member pins exactly the added hosts; a host forming the fleet also its own entry.
          const ownEntry = Option.isNone(yield* membership.member(self))
            ? (body.newHost?.members ?? []).filter((host) => host.environmentId === self)
            : [];
          yield* membership.add([...ownEntry, ...body.hosts].map(pin));
          yield* credentials.addHolders(
            (body.newHost?.grants ?? []).map((grant) => grant.credentialId),
            body.hosts.map((host) => host.environmentId),
          );
        }
        return answer("succeeded");
      }
      case "host.remove": {
        const body = yield* decodeHostRemove(payload.body);
        // A cooperative removed host forgets the fleet; a hostile one is no worse off.
        if (body.environmentId === self) yield* membership.replace([]);
        else yield* membership.remove(body.environmentId);
        // A removed host is no holder, so no member offers it a credential again (7.3).
        yield* credentials.dropHolder(body.environmentId);
        return answer("succeeded");
      }
      case "policy.change": {
        const body = yield* decodePolicyChange(payload.body);
        yield* policies.set(body.policy);
        return answer("succeeded");
      }
      case "credential.propagate": {
        const grant = yield* decodeGrant(payload.body);
        return yield* credentials.applyGrant({
          grant,
          // The sending host holds the credential too; without it every receiver refuses the
          // sealed copy because its sender is not a holder (FleetCredentials.receive).
          holders: [
            ...payload.targets.map((target) => EnvironmentId.make(target)),
            ...(input._tag === "approval" && input.from !== undefined ? [input.from] : []),
          ],
          approvalId: payload.id,
          envelope: input._tag === "approval" ? input.envelope : undefined,
          from: input._tag === "approval" ? input.from : undefined,
        });
      }
      default:
        return answer("skipped", NOT_YET);
    }
  });

  const acceptsProposal = Effect.fn("FleetDelivery.acceptsProposal")(function* (
    payload: FleetApprovalPayload,
    from: EnvironmentId,
  ) {
    const kind = payload.kind;
    if (!AUTOMATIC_ELIGIBLE.has(kind)) return false;
    // Handing out access is never automatic, whatever the kind (trust design 5.4).
    const scopes = FleetApprovals.requiredApprovalScopes(payload as FleetApprovals.ApprovedPayload);
    if (Option.isNone(scopes) || scopes.value.includes(AuthAccessWriteScope)) return false;
    const self = yield* environment.getEnvironmentId;
    if (from !== self && Option.isNone(yield* membership.member(from))) return false;
    const snapshot = yield* installation.read;
    if (snapshot.configOwnership !== "app-owned") return false;
    return !asksBeforeApplying(yield* policies.effective, kind);
  });

  /** The verified change, or this host's answer when it will not act on it. */
  const admit = Effect.fn("FleetDelivery.admit")(function* (input: FleetDeliveryInput) {
    const self = yield* environment.getEnvironmentId;
    if (input._tag === "approval") {
      return yield* approvals.verify(input.approval, self).pipe(
        Effect.map((verified) => ({
          payload: verified.payload as FleetApprovalPayload,
          approver: verified.approver.keyId as string | undefined,
        })),
        Effect.catchTags({
          FleetApprovalRefused: (refusal) =>
            Effect.fail(
              refusal.reason === "unknown-approver" ||
                refusal.reason === "insufficient-scope" ||
                refusal.reason === "expired"
                ? answer("needs-user", refusal.message, refusal.reason)
                : answer("failed", refusal.message),
            ),
        }),
      );
    }
    if (!input.payload.targets.includes(self)) {
      return yield* Effect.fail(answer("failed", "The proposal does not name this host."));
    }
    const accepted = yield* acceptsProposal(input.payload, input.from).pipe(
      Effect.orElseSucceed(() => false),
    );
    if (!accepted) {
      return yield* Effect.fail(
        answer("needs-user", "This host applies that change only with the owner's approval."),
      );
    }
    return { payload: input.payload, approver: undefined };
  });

  /** Whether this host should offer what it holds once the change is applied (7.3). */
  const reconcilesAfter = (
    payload: FleetApprovalPayload,
    input: FleetDeliveryInput,
    outcome: StepResult,
  ) =>
    // The coordinator offers once the whole operation is delivered (FleetOperations.run).
    outcome.phase === "succeeded" &&
    (payload.kind === "host.add" || payload.kind === "credential.propagate") &&
    input._tag === "approval" &&
    input.from !== undefined;

  const deliver = Effect.fn("FleetDelivery.deliver")(function* (input: FleetDeliveryInput) {
    const admitted = yield* admit(input).pipe(Effect.result);
    if (admitted._tag === "Failure") {
      const failure = admitted.failure;
      return yield* "phase" in failure ? Effect.succeed(failure) : Effect.fail(failure);
    }
    const { payload, approver } = admitted.success;
    const outcome = yield* applyOnce(input, payload, approver);
    if (reconcilesAfter(payload, input, outcome)) {
      yield* credentials.reconcile.pipe(Effect.ignore({ log: true }));
    }
    return outcome;
  });

  const applyOnce = Effect.fn("FleetDelivery.applyOnce")(function* (
    input: FleetDeliveryInput,
    payload: FleetApprovalPayload,
    approver: string | undefined,
  ) {
    return yield* ledger.exclusive(
      Effect.gen(function* () {
        const done = yield* ledger.applied(payload.id);
        if (Option.isSome(done)) return done.value;
        const keys = objectKeys(payload);
        if (Option.isNone(keys)) {
          const unsupported = answer("skipped", NOT_YET);
          yield* ledger.recordApplied(payload.id, unsupported);
          return unsupported;
        }
        const stamp = { iat: payload.iat, id: payload.id };
        const live = yield* ledger.current(keys.value, stamp);
        if (live.length === 0) {
          const superseded = answer(
            "skipped",
            "A newer change to the same setting was applied here.",
            "superseded",
          );
          yield* ledger.recordApplied(payload.id, superseded);
          return superseded;
        }
        const outcome = yield* apply(payload, live, approver, input).pipe(
          Effect.catchTags({
            ServerSettingsError: (error) =>
              error.operation === "write-managed-setting" ||
              error.operation === "use-disallowed-provider"
                ? Effect.succeed(answer("failed", "The installation manages this setting here."))
                : Effect.fail(new FleetError({ reason: "failed", detail: error.message })),
            SchemaError: () =>
              Effect.succeed(answer("failed", "The change is not valid on this host.")),
          }),
        );
        // Waiting for a credential is not an answer yet: the next delivery or offer completes it.
        if (outcome.phase === "pending") return outcome;
        if (outcome.phase === "succeeded") yield* ledger.recordObjects(live, stamp);
        yield* ledger.recordApplied(payload.id, outcome);
        return outcome;
      }),
    );
  });

  return FleetDelivery.of({ deliver });
});

export const layer = Layer.effect(FleetDelivery, make);
