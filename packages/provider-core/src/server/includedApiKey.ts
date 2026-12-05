import {
  ProviderSetupError,
  type CredentialScope,
  type ProviderAuthMethod,
  type ProviderBurnRoute,
  type ProviderInstanceId,
  type ResolvedProviderInstanceEnvironment,
  type ServerProviderUsageLimits,
  type ServerProviderUsageWindow,
} from "@t3tools/contracts";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";

import { routeCredentialVariable } from "./burnRoutesResolver.ts";
import * as ProviderHost from "./ProviderHost.ts";
import type { ProviderAuthFlowContext } from "./providerAuthFlow.ts";

/**
 * The API credit some plans bundle with the subscription (ChatGPT Pro and Business, Claude Max,
 * Ultra and Team). It is spent with an API key of the organization the plan links, so it is a
 * second route of the same subscription. An optional admin key of that organization lets the
 * server read what has been spent; neither provider reports a balance any other way.
 */

export const INCLUDED_API_ROUTE_ID = "included-api";
export const INCLUDED_API_KEY_METHOD = "included-api-key";
const API_KEY_FIELD = "apiKey";
const ADMIN_KEY_FIELD = "adminKey";

export interface IncludedApiKeys {
  readonly apiKey: string;
  readonly adminKey?: string;
}

export interface IncludedApiProvider {
  /** "OpenAI" or "Anthropic". */
  readonly organization: string;
  /** The variable the CLI reads, e.g. `OPENAI_API_KEY`. */
  readonly variable: string;
  /** Where the route's admin key is kept, e.g. `OPENAI_ADMIN_KEY`. No CLI reads it. */
  readonly adminVariable: string;
  readonly isApiKey: (key: string) => boolean;
  readonly isAdminKey: (key: string) => boolean;
}

export const OPENAI_INCLUDED_API: IncludedApiProvider = {
  organization: "OpenAI",
  variable: "OPENAI_API_KEY",
  adminVariable: "OPENAI_ADMIN_KEY",
  isApiKey: (key) => /^sk-(?!admin-|ant-)[A-Za-z0-9_-]{20,}$/.test(key),
  isAdminKey: (key) => /^sk-admin-[A-Za-z0-9_-]{20,}$/.test(key),
};

export const ANTHROPIC_INCLUDED_API: IncludedApiProvider = {
  organization: "Anthropic",
  variable: "ANTHROPIC_API_KEY",
  adminVariable: "ANTHROPIC_ADMIN_KEY",
  isApiKey: (key) => /^sk-ant-api\d*-[A-Za-z0-9_-]{20,}$/.test(key),
  isAdminKey: (key) => /^sk-ant-admin\d*-[A-Za-z0-9_-]{20,}$/.test(key),
};

const decoder = new TextDecoder();
const encoder = new TextEncoder();

/** The keys as the fleet shares them: one JSON string, so both travel in one grant. */
export function encodeIncludedApiKeys(keys: IncludedApiKeys): string {
  return JSON.stringify(keys.adminKey ? keys : { apiKey: keys.apiKey });
}

export function decodeIncludedApiKeys(
  text: string,
  provider: IncludedApiProvider,
): IncludedApiKeys | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    // A bare key from an older sender or a hand-made grant.
    const key = text.trim();
    return provider.isApiKey(key) ? { apiKey: key } : undefined;
  }
  if (typeof parsed !== "object" || parsed === null) return undefined;
  const { apiKey, adminKey } = parsed as Record<string, unknown>;
  if (typeof apiKey !== "string" || !provider.isApiKey(apiKey.trim())) return undefined;
  return typeof adminKey === "string" && provider.isAdminKey(adminKey.trim())
    ? { apiKey: apiKey.trim(), adminKey: adminKey.trim() }
    : { apiKey: apiKey.trim() };
}

function environmentValue(
  environment: ResolvedProviderInstanceEnvironment,
  name: string,
): string | undefined {
  return environment.find((variable) => variable.name === name)?.value.trim() || undefined;
}

/**
 * Where one instance keeps its included API keys. Keys in the instance environment are the
 * installation's and win; otherwise the keys entered in the app, in T3's credential store.
 */
export const makeIncludedApiKeyStore = Effect.fn("makeIncludedApiKeyStore")(function* (input: {
  readonly driver: string;
  readonly instanceId: ProviderInstanceId;
  readonly environment: ResolvedProviderInstanceEnvironment;
  readonly provider: IncludedApiProvider;
}) {
  const { provider, environment } = input;
  const credentials = yield* (yield* ProviderHost.ProviderHost).credentials(
    `${input.driver}:${INCLUDED_API_ROUTE_ID}`,
    input.instanceId,
  );
  const configuredKey = environmentValue(
    environment,
    routeCredentialVariable(INCLUDED_API_ROUTE_ID, provider.variable),
  );
  const configuredAdmin = environmentValue(
    environment,
    routeCredentialVariable(INCLUDED_API_ROUTE_ID, provider.adminVariable),
  );
  const configured: IncludedApiKeys | undefined = configuredKey
    ? { apiKey: configuredKey, ...(configuredAdmin ? { adminKey: configuredAdmin } : {}) }
    : undefined;
  const stored = credentials.get.pipe(
    Effect.map((bytes) =>
      Option.match(bytes, {
        onNone: () => undefined,
        onSome: (value) => decodeIncludedApiKeys(decoder.decode(value), provider),
      }),
    ),
    Effect.orElseSucceed(() => undefined),
  );
  return {
    provider,
    /** Whether the keys come from the instance environment, which the app does not change. */
    configured: configured !== undefined,
    read:
      configured === undefined ? stored : Effect.succeed<IncludedApiKeys | undefined>(configured),
    save: (keys: IncludedApiKeys) => credentials.set(encoder.encode(encodeIncludedApiKeys(keys))),
    clear: credentials.remove,
  };
});

export type IncludedApiKeyStore = Effect.Success<ReturnType<typeof makeIncludedApiKeyStore>>;

/** The sign-in method that sets the route up, listed beside the subscription's own sign-in. */
export function includedApiKeyMethod(
  provider: IncludedApiProvider,
  stored: boolean,
): ProviderAuthMethod {
  return {
    id: INCLUDED_API_KEY_METHOD,
    name: `${provider.organization} API key`,
    description: `Pays with the API credit your plan includes. Paste a key from the ${provider.organization} account linked to your plan. An admin key is optional: it lets RoboCode show how much credit is left. RoboCode shares both with every host.`,
    type: "credentials",
    credentialScope: "fleet-replicable",
    remoteCapable: true,
    canRemove: stored,
  };
}

/** Asks for the keys and saves them on this host. */
export const enterIncludedApiKeys = Effect.fn("enterIncludedApiKeys")(function* (
  context: ProviderAuthFlowContext,
  store: IncludedApiKeyStore,
  failure: (detail: string) => ProviderSetupError,
) {
  const { provider } = store;
  const fail = (detail: string) => Effect.fail(failure(detail));
  if (store.configured)
    return yield* fail("This key is set in the host's configuration and can't be changed here.");
  const entered = yield* Deferred.make<IncludedApiKeys>();
  yield* context.setInteraction(
    {
      type: "credentials",
      id: INCLUDED_API_KEY_METHOD,
      fields: [
        { name: API_KEY_FIELD, label: "API key", secret: true },
        { name: ADMIN_KEY_FIELD, label: "Admin key (optional)", secret: true },
      ],
    },
    (response) => {
      if (response.type !== "credentials") return fail("Enter an API key.");
      const apiKey = response.values[API_KEY_FIELD]?.trim() ?? "";
      const adminKey = response.values[ADMIN_KEY_FIELD]?.trim() ?? "";
      if (!provider.isApiKey(apiKey))
        return fail(`That does not look like an ${provider.organization} API key.`);
      if (adminKey && !provider.isAdminKey(adminKey))
        return fail(`That does not look like an ${provider.organization} admin key.`);
      return Deferred.succeed(entered, adminKey ? { apiKey, adminKey } : { apiKey }).pipe(
        Effect.asVoid,
      );
    },
  );
  const keys = yield* Deferred.await(entered);
  // The engine interrupts a response still running when the flow ends; let it return first.
  yield* Effect.yieldNow;
  yield* context.verifying;
  yield* store
    .save(keys)
    .pipe(Effect.mapError(() => failure("Couldn't save the key on this host. Try again.")));
});

/**
 * The instance environment a route resolves against: the stored key under its route name, unless
 * the installation already set one. The resolver hands it only to sessions on this route.
 */
export function withIncludedApiKey(
  environment: ResolvedProviderInstanceEnvironment,
  provider: IncludedApiProvider,
  keys: IncludedApiKeys | undefined,
): ResolvedProviderInstanceEnvironment {
  if (keys === undefined) return environment;
  const name = routeCredentialVariable(INCLUDED_API_ROUTE_ID, provider.variable);
  if (environment.some((variable) => variable.name === name)) return environment;
  return [...environment, { name, value: keys.apiKey, sensitive: true }];
}

export interface IncludedApiRouteState {
  readonly setup: ProviderBurnRoute["setup"];
  readonly selectable: boolean;
  readonly credentialScope: CredentialScope;
}

/**
 * The route's state on this host. Undefined when the plan bundles no API credit and no key is
 * set, so the subscription shows no line for it.
 */
export function includedApiRouteState(input: {
  readonly planIncludesApi: boolean;
  readonly keys: IncludedApiKeys | undefined;
}): IncludedApiRouteState | undefined {
  if (input.keys !== undefined)
    return { setup: { state: "ready" }, selectable: true, credentialScope: "fleet-replicable" };
  if (!input.planIncludesApi) return undefined;
  return {
    setup: { state: "needs-setup", methodId: INCLUDED_API_KEY_METHOD },
    selectable: false,
    credentialScope: "fleet-replicable",
  };
}

/**
 * What a sign-in controller adds to list, run, remove and receive the API key method. A
 * controller built without a store adds nothing.
 */
export function includedApiAuth(
  store: IncludedApiKeyStore | undefined,
  options: {
    readonly fail: (operation: string, detail: string) => ProviderSetupError;
    readonly onChanged?: Effect.Effect<void>;
  },
) {
  const changed = options.onChanged ?? Effect.void;
  return {
    methods:
      store === undefined || store.configured
        ? Effect.succeed<ReadonlyArray<ProviderAuthMethod>>([])
        : store.read.pipe(
            Effect.map((keys) => [includedApiKeyMethod(store.provider, keys !== undefined)]),
          ),
    /** Undefined when `methodId` is not this method. */
    authenticate: (methodId: string, context: ProviderAuthFlowContext) =>
      store === undefined || methodId !== INCLUDED_API_KEY_METHOD
        ? undefined
        : enterIncludedApiKeys(context, store, (detail) => options.fail("start", detail)).pipe(
            Effect.andThen(changed),
          ),
    removeMethod: (methodId: string) =>
      store === undefined || methodId !== INCLUDED_API_KEY_METHOD || store.configured
        ? undefined
        : store.clear.pipe(
            Effect.mapError(() =>
              options.fail("removeMethod", "Couldn't remove the key on this host. Try again."),
            ),
            Effect.andThen(changed),
          ),
    /** Another host's keys, as the fleet delivers them. Undefined for other methods. */
    install: (methodId: string, secret: Redacted.Redacted<string>) => {
      if (store === undefined || methodId !== INCLUDED_API_KEY_METHOD) return undefined;
      const keys = decodeIncludedApiKeys(Redacted.value(secret), store.provider);
      if (keys === undefined || store.configured)
        return Effect.fail(options.fail("install", "That key isn't one this agent can use."));
      return store.save(keys).pipe(
        Effect.mapError(() =>
          options.fail("install", "Couldn't save the key on this host. Try again."),
        ),
        Effect.andThen(changed),
      );
    },
  };
}

/** The keys as the fleet reads them for sharing; undefined when this host holds none of its own. */
export function sharedIncludedApiKeys(store: IncludedApiKeyStore) {
  return store.read.pipe(
    Effect.map((keys) =>
      keys === undefined ? undefined : Redacted.make(encodeIncludedApiKeys(keys)),
    ),
  );
}

/**
 * A subscription's report with this host's API credit route in it: the route when the plan
 * bundles credit or a key is set, its line when one was read, and the plan route marked
 * selectable because the driver applies routes at spawn.
 */
export function withIncludedApiRoute(
  limits: ServerProviderUsageLimits | undefined,
  input: {
    readonly state: IncludedApiRouteState | undefined;
    readonly window: ServerProviderUsageWindow | undefined;
  },
): ServerProviderUsageLimits | undefined {
  if (limits === undefined) return undefined;
  const plan = (limits.routes ?? []).filter((route) => route.id !== INCLUDED_API_ROUTE_ID);
  const windows = limits.windows.filter((window) => window.id !== INCLUDED_API_ROUTE_ID);
  const state = input.state;
  const window = state === undefined ? undefined : input.window;
  const routes: ProviderBurnRoute[] = plan.map((route) =>
    route.kind === "plan" ? { ...route, selectable: route.setup.state === "ready" } : route,
  );
  if (state !== undefined) {
    routes.push({
      id: INCLUDED_API_ROUTE_ID,
      kind: "included-api",
      label: "API credits included with your plan",
      windowIds: window ? [window.id] : [],
      setup: state.setup,
      credentialScope: state.credentialScope,
      selectable: state.selectable,
    });
  }
  return {
    ...limits,
    windows: window ? [...windows, window] : windows,
    ...(routes.length > 0 ? { routes } : {}),
  };
}
