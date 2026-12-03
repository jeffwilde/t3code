/**
 * One installed app owns `scheme`. Other apps and old link kinds are sub-schemes
 * (the URL host). The table is read when a link is shown or opened, so stored
 * conversations keep the URL they were written with.
 *
 * `target: "self"` opens the link in this app. Any other target is that app's
 * scheme, so a shared conversation can be shown here or handed to Codex.
 */

const SCHEME = /^[a-z][a-z0-9+.-]*$/;

const BROWSER_SCHEMES = new Set([
  "about",
  "blob",
  "chrome",
  "data",
  "devtools",
  "file",
  "filesystem",
  "http",
  "https",
  "javascript",
  "view-source",
]);

export interface LinkRoute {
  /** Original scheme or product, such as `t3-thread` or `codex`. */
  readonly match: string;
  /** `self` opens it here. Otherwise the other app's scheme. */
  readonly target: string;
}

export interface LinkRouterConfig {
  readonly scheme: string;
  readonly routes: readonly LinkRoute[];
}

declare const __T3CODE_LINK_ROUTER_JSON__: string | undefined;

export function parseLinkRouterConfig(value: unknown): LinkRouterConfig | null {
  const source = typeof value === "string" ? jsonObject(value) : value;
  if (source === null || typeof source !== "object" || Array.isArray(source)) return null;
  const record = source as { readonly scheme?: unknown; readonly routes?: unknown };
  if (typeof record.scheme !== "string" || !SCHEME.test(record.scheme)) return null;
  if (!Array.isArray(record.routes)) return null;
  const routes: LinkRoute[] = [];
  for (const route of record.routes) {
    if (route === null || typeof route !== "object") return null;
    const match = (route as { readonly match?: unknown }).match;
    const target = (route as { readonly target?: unknown }).target;
    if (typeof match !== "string" || !SCHEME.test(match) || BROWSER_SCHEMES.has(match)) return null;
    if (target !== "self" && (typeof target !== "string" || !SCHEME.test(target))) return null;
    if (routes.some((existing) => existing.match === match)) continue;
    routes.push({ match, target });
  }
  return { scheme: record.scheme, routes };
}

export function linkRouterConfigFromExtra(value: unknown): LinkRouterConfig | null {
  return parseLinkRouterConfig(value);
}

/** Config compiled into a web or desktop bundle. Empty when this build has no router. */
export function bakedLinkRouterConfig(): LinkRouterConfig | null {
  const raw =
    typeof __T3CODE_LINK_ROUTER_JSON__ === "undefined" ? undefined : __T3CODE_LINK_ROUTER_JSON__;
  if (!raw?.trim()) return null;
  return parseLinkRouterConfig(raw);
}

export type LinkDispatch =
  | { readonly action: "open-here"; readonly subScheme: string; readonly url: string }
  | { readonly action: "forward"; readonly url: string };

/** The URL to show for a stored link. Unconfigured and unmatched links stay as written. */
export function displayAppLink(rawUrl: string, config: LinkRouterConfig | null): string {
  const parts = routedParts(rawUrl, config);
  if (!parts) return rawUrl;
  const outer = parts.route.target === "self" ? parts.config.scheme : parts.route.target;
  if (outer === parts.subScheme) return `${parts.subScheme}://${parts.rest}`;
  if (outer === parts.protocol && !parts.wrapped) return rawUrl;
  return `${outer}://${parts.subScheme}/${parts.rest}`;
}

/** Whether this app opens the link or another app should. */
export function dispatchAppLink(
  rawUrl: string,
  config: LinkRouterConfig | null,
): LinkDispatch | null {
  const parts = routedParts(rawUrl, config);
  if (!parts) return null;
  const inner = `${parts.subScheme}://${parts.rest}`;
  if (parts.route.target === "self" || parts.route.target === parts.config.scheme) {
    return { action: "open-here", subScheme: parts.subScheme, url: inner };
  }
  const forward =
    parts.route.target === parts.subScheme
      ? inner
      : `${parts.route.target}://${parts.subScheme}/${parts.rest}`;
  return { action: "forward", url: forward };
}

function jsonObject(value: string): unknown {
  try {
    return JSON.parse(value) as unknown;
  } catch {
    return null;
  }
}

function routedParts(rawUrl: string, config: LinkRouterConfig | null): {
  readonly config: LinkRouterConfig;
  readonly route: LinkRoute;
  readonly protocol: string;
  readonly subScheme: string;
  readonly rest: string;
  readonly wrapped: boolean;
} | null {
  if (!config) return null;
  const url = URL.parse(rawUrl);
  if (!url) return null;
  const protocol = url.protocol.replace(/:$/, "").toLowerCase();
  if (!SCHEME.test(protocol) || BROWSER_SCHEMES.has(protocol)) return null;
  const wrapped = protocol === config.scheme && SCHEME.test(url.hostname);
  const subScheme = wrapped ? url.hostname : protocol;
  const route = config.routes.find((item) => item.match === subScheme);
  if (!route) return null;
  const rest = wrapped ? pathRest(url) : nativeRest(url);
  if (!rest) return null;
  return { config, route, protocol, subScheme, rest, wrapped };
}

function pathRest(url: URL): string {
  return `${url.pathname}${url.search}${url.hash}`.replace(/^\/+/, "");
}

function nativeRest(url: URL): string {
  const path = url.pathname === "/" ? "" : url.pathname.replace(/^\/+/, "");
  const head = url.host;
  const body = head && path ? `${head}/${path}` : head || path;
  return `${body}${url.search}${url.hash}`;
}
