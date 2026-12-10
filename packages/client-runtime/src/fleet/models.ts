import {
  PROVIDER_DISPLAY_NAMES,
  type EnvironmentId,
  type FleetHostProvider,
  type FleetMember,
  type FleetOperation,
  type FleetOperationHost,
  type FleetOperationInteraction,
  type FleetOperationRequest,
  type ProviderAuthMethod,
  type ProviderBurnRoute,
  type ProviderInstanceId,
  type RepairDescriptor,
  type ServerProvider,
  type ServerProviderUsageLimits,
  type ServerProviderUsageWindow,
} from "@t3tools/contracts";

import { isFleetWideScope, signInMethodScope } from "./signIn.ts";

/**
 * Pure models the fleet screens draw from. They replace every client list of providers (S8): what
 * appears comes from what hosts advertise.
 */

export const providerLabel = (provider: Pick<ServerProvider, "driver" | "displayName">) =>
  provider.displayName ?? PROVIDER_DISPLAY_NAMES[provider.driver] ?? provider.driver;

/** Providers a sign-in screen lists: those whose host says the app can sign them in. */
export const signInProviders = <Provider extends Pick<ServerProvider, "setup">>(
  providers: ReadonlyArray<Provider>,
) => providers.filter((provider) => provider.setup?.canAuthenticate === true);

/** Providers with usage to show (Limits, widgets): those whose host reports windows or routes. */
export const usageProviders = <Provider extends Pick<ServerProvider, "enabled" | "usageLimits">>(
  providers: ReadonlyArray<Provider>,
) =>
  providers.filter(
    (provider) =>
      provider.enabled &&
      ((provider.usageLimits?.windows.length ?? 0) > 0 ||
        (provider.usageLimits?.routes?.length ?? 0) > 0),
  );

/**
 * What "Sign in" asks of the fleet for one method: a credential the hosts share is signed in once and
 * propagated. A per-host method asks nothing of the fleet: each host is signed in on its own.
 */
export function fleetSignInRequest(
  instanceId: ProviderInstanceId,
  method: Pick<ProviderAuthMethod, "id" | "credentialScope">,
): Extract<FleetOperationRequest, { kind: "credential.propagate" }> | undefined {
  const mode = signInMethodScope(method);
  // The method's scope rides along: host records do not publish it, and the grant needs it. The
  // tap that shares a sign-in is the owner's approval, including replacing a host's older key.
  return isFleetWideScope(mode)
    ? { kind: "credential.propagate", instanceId, methodId: method.id, mode, replace: true }
    : undefined;
}

export interface FleetOperationRow {
  readonly environmentId: EnvironmentId;
  readonly name: string;
  readonly phase: FleetOperationHost["phase"];
  readonly reason: FleetOperationHost["reason"];
  readonly detail: string | undefined;
  /** What the host needs from the user before its row moves on. */
  readonly waitingOn: FleetOperationInteraction | undefined;
}

/** One row per host in the operation, in fleet order, then hosts the client does not list. */
export function fleetOperationRows(
  operation: FleetOperation,
  members: ReadonlyArray<FleetMember>,
  remembered: ReadonlyMap<string, string> = new Map(),
): ReadonlyArray<FleetOperationRow> {
  const names = new Map(members.map((member) => [member.environmentId as string, member.name]));
  const order = new Map(members.map((member, index) => [member.environmentId as string, index]));
  return Object.entries(operation.hosts)
    .map(([environmentId, host]) => ({
      environmentId: environmentId as EnvironmentId,
      name: names.get(environmentId) ?? remembered.get(environmentId) ?? environmentId,
      phase: host.phase,
      reason: host.reason,
      detail: host.detail,
      waitingOn: host.phase === "needs-user" || host.interaction ? host.interaction : undefined,
    }))
    .sort(
      (left, right) =>
        (order.get(left.environmentId) ?? Number.MAX_SAFE_INTEGER) -
        (order.get(right.environmentId) ?? Number.MAX_SAFE_INTEGER),
    );
}

export const isFleetOperationDone = (operation: Pick<FleetOperation, "phase">) =>
  operation.phase !== "running";

export type FleetAgentStatus =
  | "absent"
  | "disabled"
  | "not-installed"
  | "needs-repair"
  | "needs-sign-in"
  | "ready"
  | "unknown";

/** The one status an agents-by-hosts cell shows. */
export function fleetAgentStatus(provider: FleetHostProvider | undefined): FleetAgentStatus {
  if (provider === undefined) return "absent";
  if (!provider.enabled) return "disabled";
  if (!provider.installed) return "not-installed";
  if ((provider.repair ?? []).some((repair) => repair.kind !== "provider.auth")) {
    return "needs-repair";
  }
  if (provider.auth.status === "unauthenticated") return "needs-sign-in";
  return provider.auth.status === "authenticated" ? "ready" : "unknown";
}

/** What a repair button runs. `sign-in` beats asking an agent, which beats a retry. */
export function repairPrimaryAction(repair: RepairDescriptor) {
  const order = ["sign-in", "fix-with-agent", "update-client", "retry"] as const;
  return order.find((action) => repair.actions.includes(action));
}

export interface BurnRouteLine {
  readonly route: ProviderBurnRoute;
  readonly windows: ReadonlyArray<ServerProviderUsageWindow>;
  readonly isDefault: boolean;
  /** `set-up` starts the route's sign-in method; `use-by-default` makes it the instance default. */
  readonly actions: ReadonlyArray<"set-up" | "use-by-default">;
}

/**
 * The route lines inside one subscription's Limits card (S7). A subscription that reports no routes
 * gets none, and its windows draw as before.
 */
export function burnRouteLines(
  limits: Pick<ServerProviderUsageLimits, "windows" | "routes"> | undefined,
  defaultRouteId: string | undefined,
): ReadonlyArray<BurnRouteLine> {
  const routes = limits?.routes ?? [];
  const fallbackDefault = routes.find((route) => route.selectable)?.id;
  const chosen = routes.some((route) => route.id === defaultRouteId && route.selectable)
    ? defaultRouteId
    : fallbackDefault;
  return routes.map((route) => {
    const isDefault = route.id === chosen;
    return {
      route,
      windows: (limits?.windows ?? []).filter((window) => window.routeId === route.id),
      isDefault,
      actions: [
        ...(route.setup.state === "needs-setup" ? (["set-up"] as const) : []),
        ...(route.selectable && !isDefault ? (["use-by-default"] as const) : []),
      ],
    };
  });
}

/**
 * Choices for a thread's route picker: the routes a turn can use. Empty when there is nothing to
 * pick, so the picker hides.
 */
export function routePickerOptions(
  routes: ReadonlyArray<ProviderBurnRoute>,
  selectedRouteId: string | undefined,
  defaultRouteId: string | undefined,
) {
  const options = routes.filter((route) => route.selectable);
  if (options.length < 2) return { options: [], selected: undefined };
  const selected =
    options.find((route) => route.id === selectedRouteId) ??
    options.find((route) => route.id === defaultRouteId) ??
    options[0];
  return { options, selected: selected?.id };
}

/** The hosts a shared sign-in did not reach, once every other host has finished. */
export interface ShareLeftBehind {
  readonly hosts: ReadonlyArray<EnvironmentId>;
  /** The first such host's own sentence for why, as it reported it. */
  readonly detail: string | undefined;
  /** The same share, for just those hosts; the tap that starts it approves replacing their keys. */
  readonly retry: Extract<FleetOperationRequest, { kind: "credential.propagate" }>;
}

/**
 * A shared sign-in that left hosts waiting on the user or failed. Null while any host still works,
 * for any other change, and when every host took it (or the user cancelled).
 */
export function shareLeftBehind(operation: FleetOperation): ShareLeftBehind | null {
  if (operation.request.kind !== "credential.propagate" || operation.phase === "cancelled")
    return null;
  const hosts = Object.entries(operation.hosts) as Array<[EnvironmentId, FleetOperationHost]>;
  if (hosts.some(([, host]) => host.phase === "pending" || host.phase === "running")) return null;
  const left = hosts.filter(([, host]) => host.phase === "needs-user" || host.phase === "failed");
  if (left.length === 0) return null;
  const { replacesFingerprint: _one, ...request } = operation.request;
  return {
    hosts: left.map(([environmentId]) => environmentId),
    detail: left.find(([, host]) => host.detail !== undefined)?.[1].detail,
    retry: { ...request, replace: true },
  };
}
