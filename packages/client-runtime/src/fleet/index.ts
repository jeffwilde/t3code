import {
  FleetError,
  PROVIDER_DISPLAY_NAMES,
  type EnvironmentId,
  type FleetApprovalKeyRegisterInput,
  type FleetApprovalKeyRegisterResult,
  type FleetHostProvider,
  type FleetHostRecord,
  type FleetHostRecordInput,
  type FleetMember,
  type FleetMembersResult,
  type FleetOperation,
  type FleetOperationInput,
  type FleetOperationRespondInput,
  type FleetOperationResponse,
  type FleetOperationStartInput,
  type FleetRepairPrepareInput,
  type FleetRepairPrepareResult,
  type OwnerProof,
  type ProviderAuthCancelInput,
  type ProviderAuthCompleteInput,
  type ProviderAuthInteraction,
  type ProviderAuthInteractionKind,
  type ProviderAuthRespondInput,
  type ProviderAuthResponse,
  type ProviderAuthStartInput,
  type ProviderAuthState,
  type ProviderBurnRoute,
  type ProviderDriverKind,
  type ProviderInstanceId,
  type RepairDescriptor,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";

import { compareAgentLabels, compareHostNames } from "./order.ts";
import { isLoopbackAuthorization } from "./signInNavigation.ts";

/** The fleet RPCs of the hosts a client holds sessions to, addressed by environment. */
export interface FleetRpc {
  readonly members: (environmentId: EnvironmentId) => Effect.Effect<FleetMembersResult, FleetError>;
  readonly hostRecord: (
    environmentId: EnvironmentId,
    input: FleetHostRecordInput,
  ) => Effect.Effect<FleetHostRecord, FleetError>;
  readonly startOperation: (
    environmentId: EnvironmentId,
    input: FleetOperationStartInput,
  ) => Effect.Effect<FleetOperation, FleetError>;
  readonly operation: (
    environmentId: EnvironmentId,
    input: FleetOperationInput,
  ) => Stream.Stream<FleetOperation, FleetError>;
  readonly respondOperation: (
    environmentId: EnvironmentId,
    input: FleetOperationRespondInput,
  ) => Effect.Effect<FleetOperation, FleetError>;
  readonly cancelOperation: (
    environmentId: EnvironmentId,
    input: FleetOperationInput,
  ) => Effect.Effect<FleetOperation, FleetError>;
  readonly prepareRepair: (
    environmentId: EnvironmentId,
    input: FleetRepairPrepareInput,
  ) => Effect.Effect<FleetRepairPrepareResult, FleetError>;
  /** Binds this owner device's public key to the session, so the host accepts its approvals. */
  readonly registerApprovalKey: (
    environmentId: EnvironmentId,
    input: FleetApprovalKeyRegisterInput,
  ) => Effect.Effect<FleetApprovalKeyRegisterResult, FleetError>;
  readonly providerAuth: {
    readonly state: (
      environmentId: EnvironmentId,
      instanceId: ProviderInstanceId,
    ) => Stream.Stream<ProviderAuthState, FleetError>;
    readonly start: (
      environmentId: EnvironmentId,
      input: ProviderAuthStartInput,
    ) => Effect.Effect<ProviderAuthState, FleetError>;
    readonly respond: (
      environmentId: EnvironmentId,
      input: ProviderAuthRespondInput,
    ) => Effect.Effect<ProviderAuthState, FleetError>;
    readonly cancel: (
      environmentId: EnvironmentId,
      input: ProviderAuthCancelInput,
    ) => Effect.Effect<ProviderAuthState, FleetError>;
    readonly complete: (
      environmentId: EnvironmentId,
      input: ProviderAuthCompleteInput,
    ) => Effect.Effect<ProviderAuthState, FleetError>;
  };
  /** Route lines of one subscription, from the host's provider snapshot. */
  readonly burnRoutes: (
    environmentId: EnvironmentId,
    instanceId: ProviderInstanceId,
  ) => Stream.Stream<ReadonlyArray<ProviderBurnRoute>, FleetError>;
}

/** What each client supplies; web, desktop and phone differ only here. */
export interface FleetPlatformAdapter<CodeEntry = unknown> {
  readonly openUrl: (url: string) => Effect.Effect<void>;
  /** Where the client can take a loopback OAuth callback (desktop): resolves with the callback URL. */
  readonly captureLoopback?: (authorizationUrl: string) => Effect.Effect<string, FleetError>;
  /** The platform's field for a code the provider page shows. */
  readonly CodeEntry: CodeEntry;
}

/** One provider's sign-in on one host, driven from this client. */
export interface ProviderSignIn {
  readonly state: Stream.Stream<ProviderAuthState, FleetError>;
  readonly start: (methodId?: string) => Effect.Effect<ProviderAuthState, FleetError>;
  /** Answers a step of the sign-in the host is running. */
  readonly respond: (
    interactionId: string,
    response: ProviderAuthResponse,
  ) => Effect.Effect<ProviderAuthState, FleetError>;
  readonly cancel: (flowId: string) => Effect.Effect<ProviderAuthState, FleetError>;
  /** Hands the host a callback this device captured through `captureLoopback`. */
  readonly complete: (callbackUrl: string) => Effect.Effect<ProviderAuthState, FleetError>;
}

// This layer renders a code field, so hosts send `code` here and never `terminal`.
const SIGN_IN_INTERACTION_KINDS: ReadonlyArray<ProviderAuthInteractionKind> = [
  "browser",
  "deviceCode",
  "credentials",
  "code",
];

// A page that asks for consent opens once the user accepts it, as Settings' sign-in does.
const pageToOpen = (interaction: ProviderAuthInteraction | null | undefined) => {
  if (interaction?.type === "browser") {
    return interaction.requiresConsent ? undefined : interaction.url;
  }
  if (interaction?.type === "deviceCode" || interaction?.type === "code") return interaction.url;
  return undefined;
};

// A loopback page the platform can catch: it opens the page itself and hands back the redirect.
const loopbackPage = (
  platform: FleetPlatformAdapter,
  interaction: ProviderAuthInteraction | null | undefined,
) =>
  platform.captureLoopback !== undefined &&
  interaction?.type === "browser" &&
  interaction.acceptsCallback === true &&
  isLoopbackAuthorization(interaction.url)
    ? interaction.url
    : undefined;

/**
 * Opens, through the platform, the page each step returned by `start` or `respond` names. Where the
 * platform captures loopback redirects, a loopback page runs to completion inside `start` or
 * `respond`, which then return the finished state.
 */
export function useProviderSignIn(
  rpc: FleetRpc,
  platform: FleetPlatformAdapter,
  environmentId: EnvironmentId,
  instanceId: ProviderInstanceId,
): ProviderSignIn {
  const state = rpc.providerAuth.state(environmentId, instanceId);
  const current = Effect.gen(function* () {
    // Read from the host rather than cached: clients rebuild this model on every render.
    const latest = Option.getOrUndefined(yield* Stream.runHead(state));
    if (latest === undefined || latest.flowId === null) {
      return yield* new FleetError({ reason: "invalid", detail: "No sign-in is running." });
    }
    return { ...latest, flowId: latest.flowId };
  });
  const completeFlow = (flowId: string, callbackUrl: string) =>
    rpc.providerAuth.complete(environmentId, { instanceId, flowId, callbackUrl });
  const capture = (flowId: string, url: string) =>
    Effect.flatMap(platform.captureLoopback!(url), (callbackUrl) =>
      completeFlow(flowId, callbackUrl),
    );
  // The browser and code steps of one sign-in often share a page; it opens once.
  const show = (next: ProviderAuthState, alreadyOpen: string | undefined) => {
    const loopback = loopbackPage(platform, next.interaction);
    if (loopback !== undefined && next.flowId !== null && pageToOpen(next.interaction)) {
      return capture(next.flowId, loopback);
    }
    const url = pageToOpen(next.interaction);
    return url === undefined || url === alreadyOpen
      ? Effect.succeed(next)
      : Effect.as(platform.openUrl(url), next);
  };

  return {
    state,
    start: (methodId) =>
      rpc.providerAuth
        .start(environmentId, {
          instanceId,
          ...(methodId === undefined ? {} : { methodId }),
          callbackMode: platform.captureLoopback === undefined ? "server" : "client",
          interactionKinds: SIGN_IN_INTERACTION_KINDS,
        })
        .pipe(Effect.flatMap((started) => show(started, undefined))),
    respond: Effect.fn("ProviderSignIn.respond")(function* (
      interactionId: string,
      response: ProviderAuthResponse,
    ) {
      const running = yield* current;
      const answered = running.interaction?.id === interactionId ? running.interaction : null;
      const accepted =
        answered?.type === "browser" &&
        answered.requiresConsent &&
        response.type === "browser" &&
        response.action === "accept";
      const next = yield* rpc.providerAuth.respond(environmentId, {
        instanceId,
        flowId: running.flowId,
        interactionId,
        response,
      });
      if (accepted) {
        const loopback = loopbackPage(platform, answered);
        if (loopback !== undefined && next.flowId !== null && next.phase === "waiting") {
          return yield* capture(next.flowId, loopback);
        }
        yield* platform.openUrl(answered.url);
        return yield* show(next, answered.url);
      }
      return yield* show(next, pageToOpen(answered));
    }),
    cancel: (flowId) => rpc.providerAuth.cancel(environmentId, { instanceId, flowId }),
    complete: Effect.fn("ProviderSignIn.complete")(function* (callbackUrl: string) {
      const running = yield* current;
      return yield* completeFlow(running.flowId, callbackUrl);
    }),
  };
}

/** One fleet operation as its coordinator reports it. */
export interface FleetOperationModel {
  readonly state: Stream.Stream<FleetOperation, FleetError>;
  /** Answers what the host `environmentId` is waiting on. */
  readonly respond: (
    environmentId: EnvironmentId,
    interactionId: string,
    response: FleetOperationResponse,
  ) => Effect.Effect<FleetOperation, FleetError>;
  readonly cancel: Effect.Effect<FleetOperation, FleetError>;
}

export function useFleetOperation(
  rpc: FleetRpc,
  coordinator: EnvironmentId,
  operationId: string,
): FleetOperationModel {
  return {
    state: rpc.operation(coordinator, { operationId }),
    respond: (environmentId, interactionId, response) =>
      rpc.respondOperation(coordinator, { operationId, environmentId, interactionId, response }),
    cancel: rpc.cancelOperation(coordinator, { operationId }),
  };
}

/** The ways one subscription pays for usage, and the fleet operations that change them. */
export interface BurnRoutesModel {
  readonly routes: Stream.Stream<ReadonlyArray<ProviderBurnRoute>, FleetError>;
  readonly setUp: (routeId: string, proof: OwnerProof) => Effect.Effect<FleetOperation, FleetError>;
  readonly useByDefault: (
    routeId: string,
    proof: OwnerProof,
  ) => Effect.Effect<FleetOperation, FleetError>;
}

export function useBurnRoutes(
  rpc: FleetRpc,
  environmentId: EnvironmentId,
  instanceId: ProviderInstanceId,
): BurnRoutesModel {
  const route = (routeId: string) => ({ kind: "route.setup" as const, instanceId, routeId });
  return {
    routes: rpc.burnRoutes(environmentId, instanceId),
    setUp: (routeId, proof) =>
      rpc.startOperation(environmentId, { request: route(routeId), proof }),
    useByDefault: (routeId, proof) =>
      rpc.startOperation(environmentId, {
        request: { ...route(routeId), makeDefault: true },
        proof,
      }),
  };
}

export interface FleetViewModel {
  readonly hosts: ReadonlyArray<{
    readonly member: FleetMember;
    readonly record: FleetHostRecord | undefined;
  }>;
  readonly agents: ReadonlyArray<{
    /** `fleetAgentKey`: the driver, or a registry agent's driver and instance. */
    readonly key: string;
    readonly driver: ProviderDriverKind;
    readonly hosts: ReadonlyArray<{
      readonly environmentId: EnvironmentId;
      readonly provider: FleetHostProvider | undefined;
    }>;
  }>;
  readonly repairs: ReadonlyArray<RepairDescriptor>;
}

/**
 * A fleet host's name as hosts report themselves: their hostname, lowercase. Its own record wins
 * over the name pinned when it joined, which may be an older display name ("Macked").
 */
export const fleetHostName = (name: string) => name.trim().toLowerCase();

/** One agent as users see it: a driver, except registry agents, which differ by instance. */
export const fleetAgentKey = (provider: { readonly driver: string; readonly instanceId: string }) =>
  provider.driver === "acpRegistry" ? `acpRegistry:${provider.instanceId}` : provider.driver;

/**
 * Hosts read alphabetically and agents in the fixed agent order, with one cell per member. An agent no host
 * runs (installed and turned on), such as a retired driver, is left out.
 */
export function fleetViewModel(
  members: ReadonlyArray<FleetMember>,
  records: ReadonlyArray<FleetHostRecord>,
): FleetViewModel {
  const recordById = new Map(records.map((record) => [record.environmentId, record]));
  // One order everywhere, whatever each host's state: alphabetical by name.
  const hosts = members
    .map((member) => {
      const record = recordById.get(member.environmentId);
      return { member: { ...member, name: fleetHostName(record?.name ?? member.name) }, record };
    })
    .sort((left, right) => compareHostNames(left.member.name, right.member.name));
  const providers = hosts.flatMap(({ record }) => record?.providers ?? []);
  const running = providers.filter((provider) => provider.installed && provider.enabled);
  return {
    hosts,
    agents: Array.from(
      new Map(running.map((provider) => [fleetAgentKey(provider), provider])),
      ([key, first]) => ({
        key,
        driver: first.driver,
        label:
          (first.driver === "acpRegistry" ? first.displayName : undefined) ??
          PROVIDER_DISPLAY_NAMES[first.driver] ??
          first.displayName ??
          key,
        hosts: hosts.map(({ member, record }) => ({
          environmentId: member.environmentId,
          provider: record?.providers.find((provider) => fleetAgentKey(provider) === key),
        })),
      }),
    )
      .sort((left, right) => compareAgentLabels(left.label, right.label))
      .map(({ label: _label, ...agent }) => agent),
    repairs: providers.flatMap((provider) => provider.repair ?? []),
  };
}

export * from "./agents.ts";
export * from "./attention.ts";
export * from "./environmentFleetRpc.ts";
export * from "./fleetUpdate.ts";
export * from "./hosts.ts";
export * from "./hostsHeader.ts";
export * from "./shownBinaryPath.ts";
export * from "./joinAttachedHosts.ts";
export * from "./liveFleet.ts";
export * from "./models.ts";
export * from "./needsAttention.ts";
export * from "./order.ts";
export * from "./ownerApproval.ts";
export * from "./runtimeFleetRpc.ts";
export * from "./sharedSignIn.ts";
export * from "./signIn.ts";
export * from "./signInNavigation.ts";
export { formatConjunctionList } from "../listFormat.ts";
