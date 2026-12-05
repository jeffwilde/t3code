/**
 * Ways to pay in harnesses that reach several model providers (OpenCode, Pi). Each provider's
 * credential lives in the harness under a provider id, and a model's slug names that id
 * (`openai/gpt-5`, `openai-codex/gpt-5`), so a route is the provider id a model runs through:
 * choosing the route chooses the slug, and the harness spends that provider's credential.
 */
import type {
  ProviderBurnRoute,
  ServerProvider,
  ServerProviderUsageLimits,
} from "@t3tools/contracts";

export type RouteFamily = "openai" | "anthropic" | "mistral";

export interface HarnessRoute {
  readonly id: string;
  readonly family: RouteFamily;
  readonly kind: "plan" | "payg";
  readonly label: string;
  /** The provider id model slugs on this route start with. */
  readonly prefix: string;
}

/** How a harness stores one provider's credential. */
export interface HarnessCredential {
  readonly providerId: string;
  readonly kind: "oauth" | "api";
}

const PLAN_LABEL: Readonly<Record<RouteFamily, string>> = {
  openai: "ChatGPT plan",
  anthropic: "Claude plan",
  mistral: "Mistral plan",
};
const API_LABEL: Readonly<Record<RouteFamily, string>> = {
  openai: "OpenAI API credit",
  anthropic: "Anthropic API credit",
  mistral: "Mistral API credit",
};
const ENV_KEY: Readonly<Record<RouteFamily, string>> = {
  openai: "OPENAI_API_KEY",
  anthropic: "ANTHROPIC_API_KEY",
  mistral: "MISTRAL_API_KEY",
};

const route = (family: RouteFamily, kind: "plan" | "payg", prefix: string): HarnessRoute => ({
  id: `${family}-${kind === "plan" ? "plan" : "api"}`,
  family,
  kind,
  label: kind === "plan" ? PLAN_LABEL[family] : API_LABEL[family],
  prefix,
});

/** Harness route ids, e.g. "openai-plan" and "anthropic-api". */
export const isHarnessRouteId = (id: string): boolean =>
  /^(openai|anthropic|mistral)-(plan|api)$/.test(id);

const hasKey = (env: Readonly<Record<string, string | undefined>>, family: RouteFamily) =>
  (env[ENV_KEY[family]]?.trim() ?? "").length > 0;

/**
 * Pi keeps the ChatGPT plan under its own provider id, `openai-codex`, beside an `openai` API key,
 * so both OpenAI routes can exist at once. Anthropic has one id: the stored credential, OAuth
 * (the Claude plan) or a key, wins over the environment, so one Anthropic route exists at a time.
 */
export function piRoutes(
  credentials: ReadonlyArray<HarnessCredential>,
  env: Readonly<Record<string, string | undefined>>,
): ReadonlyArray<HarnessRoute> {
  const stored = new Map(credentials.map((credential) => [credential.providerId, credential.kind]));
  const routes: HarnessRoute[] = [];
  if (stored.get("openai-codex") === "oauth") routes.push(route("openai", "plan", "openai-codex"));
  if (stored.get("openai") === "api" || (!stored.has("openai") && hasKey(env, "openai")))
    routes.push(route("openai", "payg", "openai"));
  const anthropic = stored.get("anthropic");
  if (anthropic === "oauth") routes.push(route("anthropic", "plan", "anthropic"));
  else if (anthropic === "api" || hasKey(env, "anthropic"))
    routes.push(route("anthropic", "payg", "anthropic"));
  if (stored.get("mistral") === "api" || (!stored.has("mistral") && hasKey(env, "mistral")))
    routes.push(route("mistral", "payg", "mistral"));
  return routes;
}

/**
 * OpenCode keeps one credential per provider id (`openai`, `anthropic`, `mistral`), OAuth or a
 * key, and a stored one wins over the environment: one route per provider at a time.
 */
export function openCodeRoutes(
  credentials: ReadonlyArray<HarnessCredential>,
  env: Readonly<Record<string, string | undefined>>,
): ReadonlyArray<HarnessRoute> {
  const stored = new Map(credentials.map((credential) => [credential.providerId, credential.kind]));
  const routes: HarnessRoute[] = [];
  for (const family of ["openai", "anthropic", "mistral"] as const) {
    const kind = stored.get(family);
    if (kind === "oauth" && family !== "mistral") routes.push(route(family, "plan", family));
    else if (kind === "api" || (kind === undefined && hasKey(env, family)))
      routes.push(route(family, "payg", family));
  }
  return routes;
}

/** Reads `{ "<provider>": { "type": "oauth" | "api" | "api_key", ... } }` (auth.json). */
export function credentialsFromAuthJson(contents: string): ReadonlyArray<HarnessCredential> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(contents);
  } catch {
    return [];
  }
  if (parsed === null || typeof parsed !== "object") return [];
  return Object.entries(parsed as Record<string, unknown>).flatMap(
    ([providerId, value]): ReadonlyArray<HarnessCredential> => {
      if (value === null || typeof value !== "object") return [];
      const entry = value as { readonly type?: unknown; readonly key?: unknown };
      if (entry.type === "oauth") return [{ providerId, kind: "oauth" as const }];
      if (entry.type === "api" || entry.type === "api_key" || entry.type === "key")
        return [{ providerId, kind: "api" as const }];
      return typeof entry.key === "string" ? [{ providerId, kind: "api" as const }] : [];
    },
  );
}

const prefixOf = (slug: string) => {
  const separator = slug.indexOf("/");
  return separator < 0 ? undefined : slug.slice(0, separator);
};

/** The route a model slug runs through, if any. */
export function routeForModel(
  routes: ReadonlyArray<HarnessRoute>,
  slug: string,
): HarnessRoute | undefined {
  const prefix = prefixOf(slug);
  return prefix === undefined ? undefined : routes.find((entry) => entry.prefix === prefix);
}

/**
 * `slug` moved to `routeId`'s provider id when the route is of the same family and the harness
 * offers that model there; otherwise `slug` unchanged.
 */
export function slugOnRoute(
  routes: ReadonlyArray<HarnessRoute>,
  slug: string,
  routeId: string | undefined,
  available: ReadonlyArray<string>,
): string {
  const target = routes.find((entry) => entry.id === routeId);
  const current = routeForModel(routes, slug);
  if (target === undefined || current === undefined || current.id === target.id) return slug;
  if (current.family !== target.family) return slug;
  const moved = `${target.prefix}/${slug.slice(current.prefix.length + 1)}`;
  return available.includes(moved) ? moved : slug;
}

/** Usage limits with the harness routes declared, each listing the model slugs it runs. */
export function limitsWithHarnessRoutes(
  limits: ServerProviderUsageLimits | undefined,
  routes: ReadonlyArray<HarnessRoute>,
  slugs: ReadonlyArray<string>,
  checkedAt: string,
): ServerProviderUsageLimits | undefined {
  if (routes.length === 0) return limits;
  const declared: ProviderBurnRoute[] = routes.map((entry) => ({
    id: entry.id,
    kind: entry.kind,
    label: entry.label,
    windowIds: [],
    setup: { state: "ready" },
    credentialScope: "per-host",
    models: slugs.filter((slug) => prefixOf(slug) === entry.prefix),
    selectable: true,
  }));
  const base = limits ?? { checkedAt, windows: [] };
  return {
    ...base,
    routes: [
      ...(base.routes ?? []).filter((existing) => !isHarnessRouteId(existing.id)),
      ...declared,
    ],
  };
}

/** The snapshot with its harness routes declared; the agent then applies a chat's route. */
export function withHarnessRoutes(
  snapshot: ServerProvider,
  routes: ReadonlyArray<HarnessRoute>,
): ServerProvider {
  if (routes.length === 0) return snapshot;
  const usageLimits = limitsWithHarnessRoutes(
    snapshot.usageLimits,
    routes,
    snapshot.models.map((model) => model.slug),
    snapshot.checkedAt,
  );
  return { ...snapshot, burnRoutes: true, ...(usageLimits ? { usageLimits } : {}) };
}

/** Harness routes as a snapshot declares them, for apply at session start. */
export function harnessRoutesOf(snapshot: ServerProvider | undefined): ReadonlyArray<HarnessRoute> {
  return (snapshot?.usageLimits?.routes ?? []).flatMap((declared) => {
    if (!isHarnessRouteId(declared.id)) return [];
    const [family, kind] = declared.id.split("-") as [RouteFamily, "plan" | "api"];
    const prefix = declared.models?.[0] === undefined ? undefined : prefixOf(declared.models[0]);
    return prefix === undefined
      ? []
      : [
          {
            id: declared.id,
            family,
            kind: kind === "plan" ? "plan" : "payg",
            label: declared.label,
            prefix,
          } satisfies HarnessRoute,
        ];
  });
}
