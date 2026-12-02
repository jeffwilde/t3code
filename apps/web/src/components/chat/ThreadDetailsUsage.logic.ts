import {
  EnvironmentId,
  INCLUDED_API_WINDOW_ID,
  ProviderDriverKind,
  type IncludedApiAllowance,
  type ProviderInstanceId,
  type ServerProvider,
  type ServerProviderUsageLimits,
  type ServerProviderUsageWindow,
  type UsageLimitSourceSnapshots,
} from "@t3tools/contracts";
import {
  collectLimitAccounts,
  collectLimitPools,
  collectProviderUsageLimits,
  displayLimitWindows,
  hubRoutes,
  includedApiWindowForSelection,
  instanceHubs,
  type LimitPoolWindow,
} from "@t3tools/shared/usageLimits";
import { limitsNotice } from "@t3tools/shared/usageLimitsCopy";

export type ThreadDetailsLimits =
  | { readonly kind: "instance"; readonly limits: ServerProviderUsageLimits }
  | {
      readonly kind: "pool";
      readonly windows: readonly LimitPoolWindow[];
      readonly includedApi?: ServerProviderUsageWindow;
    };

// collectLimitAccounts keys its input by environment; the card reads one, so any id serves.
const CARD_ENVIRONMENT = EnvironmentId.make("thread-details");
const MISTRAL = ProviderDriverKind.make("mistral");

/**
 * Windows on a Mistral connection whose model ids include this thread's model.
 * An OpenCode model `mistral/<id>` spends the API allowance, so that row follows the model.
 */
function linkedMistralWindows(
  driver: ServerProvider["driver"],
  model: string | null,
  providers: readonly ServerProvider[],
): { readonly checkedAt: string; readonly windows: readonly ServerProviderUsageWindow[] } | null {
  if (driver === MISTRAL || model === null) return null;
  const linked = providers.flatMap((provider) => {
    if (provider.driver !== MISTRAL || !provider.usageLimits) return [];
    const windows = provider.usageLimits.windows.filter((window) =>
      window.modelIds?.includes(model),
    );
    return windows.length === 0 ? [] : [{ checkedAt: provider.usageLimits.checkedAt, windows }];
  });
  if (linked.length === 0) return null;
  const newest = linked.reduce((best, entry) =>
    Date.parse(entry.checkedAt) > Date.parse(best.checkedAt) ? entry : best,
  );
  const seen = new Set<string>();
  return {
    checkedAt: newest.checkedAt,
    windows: linked
      .flatMap((entry) => entry.windows)
      .filter((window) => {
        if (seen.has(window.id)) return false;
        seen.add(window.id);
        return true;
      }),
  };
}

function withLinkedWindows(
  limits: ServerProviderUsageLimits,
  linked: { readonly windows: readonly ServerProviderUsageWindow[] } | null,
): ServerProviderUsageLimits {
  if (!linked) return limits;
  const ids = new Set(limits.windows.map((window) => window.id));
  const extra = linked.windows.filter((window) => !ids.has(window.id));
  return extra.length === 0 ? limits : { ...limits, windows: [...limits.windows, ...extra] };
}

function withIncludedApi(
  limits: ServerProviderUsageLimits,
  window: ServerProviderUsageWindow | undefined,
): ServerProviderUsageLimits {
  if (!window || limits.windows.some((candidate) => candidate.id === window.id)) return limits;
  return { ...limits, windows: [...limits.windows, window] };
}

export function resolveThreadDetailsLimits(
  providerInstanceId: ProviderInstanceId | null,
  model: string | null,
  providers: readonly ServerProvider[],
  sources: UsageLimitSourceSnapshots,
  now: number,
  includedApiAllowances?: readonly IncludedApiAllowance[],
): ThreadDetailsLimits | null {
  const provider = providers.find((entry) => entry.instanceId === providerInstanceId);
  if (!provider) return null;
  const includedApi =
    providerInstanceId !== null && model !== null
      ? includedApiWindowForSelection(
          providers,
          { instanceId: providerInstanceId, model },
          { includedApiAllowances },
        )
      : undefined;
  const report = collectProviderUsageLimits(provider.instanceId, providers, sources, now, model);
  // Only this instance's data: the report keeps one instance per login, and any other entry may be
  // a different login or workspace, so fall back to the instance's own snapshot.
  const own =
    report?.accounts.find((entry) => entry.instanceId === provider.instanceId)?.limits ??
    provider.usageLimits;
  const linked = linkedMistralWindows(provider.driver, model, providers);
  if (!own) {
    const includedCheckedAt = includedApi
      ? providers.find((entry) => entry.usageLimits?.windows.includes(includedApi))?.usageLimits
          ?.checkedAt
      : undefined;
    const checkedAt =
      includedCheckedAt !== undefined && linked
        ? Date.parse(includedCheckedAt) >= Date.parse(linked.checkedAt)
          ? includedCheckedAt
          : linked.checkedAt
        : (includedCheckedAt ?? linked?.checkedAt);
    const windows = [
      ...(linked?.windows ?? []),
      ...(includedApi && !linked?.windows.some((window) => window.id === includedApi.id)
        ? [includedApi]
        : []),
    ];
    return checkedAt !== undefined && windows.length > 0
      ? { kind: "instance", limits: { checkedAt, windows } }
      : null;
  }
  const combined = withIncludedApi(withLinkedWindows(own, linked), includedApi);
  const hubs = instanceHubs(provider, sources);
  if (limitsNotice(own) !== null && linked && hubs.length === 0 && includedApi === undefined) {
    return {
      kind: "instance",
      limits: { checkedAt: linked.checkedAt, windows: [...linked.windows] },
    };
  }
  if (limitsNotice(own) === null || hubs.length === 0) {
    return { kind: "instance", limits: combined };
  }
  // An instance sent to a hub reads no limits of its own; its hub pools the accounts it spends.
  const pooled = hubPool(provider.driver, model, providers, hubs, now);
  if (!pooled) return { kind: "instance", limits: combined };
  if (
    !includedApi ||
    pooled.windows.some((window) =>
      window.members.some((member) => member.window.id === INCLUDED_API_WINDOW_ID),
    )
  ) {
    return pooled;
  }
  return { ...pooled, includedApi };
}

export function resolveThreadHttpQuotas(
  providerInstanceId: ProviderInstanceId | null,
  sources: UsageLimitSourceSnapshots,
) {
  if (providerInstanceId === null) return [];
  return sources.flatMap((source) =>
    source.kind === "http"
      ? (source.quotaAccounts ?? []).flatMap((account) =>
          account.providerInstanceId === providerInstanceId
            ? account.windows.map((window) => ({
                key: JSON.stringify([source.id, account.id, window.id]),
                accountLabel: account.label,
                window,
              }))
            : [],
        )
      : [],
  );
}

export function nextPoolReset(window: LimitPoolWindow, now: number) {
  const pooled = window.members.length > 1;
  return (
    window.resets.find((reset) => reset.at > now && (!pooled || reset.restoresPercent > 0)) ?? null
  );
}

function hubPool(
  driver: ServerProvider["driver"],
  model: string | null,
  providers: readonly ServerProvider[],
  sources: UsageLimitSourceSnapshots,
  now: number,
): Extract<ThreadDetailsLimits, { readonly kind: "pool" }> | null {
  const routes = hubRoutes(sources, driver, model);
  const routed = sources.map((source) => ({
    ...source,
    accounts: source.accounts.filter(routes),
  }));
  const readable = routed
    .flatMap((source) => source.accounts)
    .filter((account) => limitsNotice(account.usageLimits) === null);
  if (readable.length === 0) return null;
  // A signed-in login joins the pool only as a fresher reading of an account the hub routes to.
  const signedIn = providers.filter((provider) =>
    readable.some(
      (account) =>
        account.driver === provider.driver &&
        account.workspaceId === provider.auth.workspaceId &&
        account.email !== undefined &&
        account.email.toLowerCase() === provider.auth.email?.toLowerCase(),
    ),
  );
  const presentations = new Map([
    [
      CARD_ENVIRONMENT,
      {
        entry: { target: { label: "" } },
        serverConfig: { providers: signedIn, usageLimitSources: routed },
      },
    ],
  ]);
  const pools = collectLimitPools(collectLimitAccounts(presentations), now);
  return pools.length > 0 ? { kind: "pool", windows: pools.flatMap(displayLimitWindows) } : null;
}

export function poolSources(window: LimitPoolWindow) {
  const hubs = window.members.flatMap(({ account }) =>
    account.environments.length === 0 && account.sourceLabel ? [account.sourceLabel] : [],
  );
  const signedIn = window.members.some(({ account }) => account.environments.length > 0);
  return { hubs: [...new Set(hubs)], signedIn };
}
