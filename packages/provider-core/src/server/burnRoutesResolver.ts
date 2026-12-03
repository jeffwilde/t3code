import type { ResolvedProviderInstanceEnvironment } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as BurnRoutes from "./burnRoutes.ts";

/**
 * A route's credential is an instance environment variable no CLI reads,
 * `T3CODE_ROUTE_<ROUTE>__<VARIABLE>`, so a spawn that skips the resolver never spends it.
 */
export const ROUTE_CREDENTIAL_PREFIX = "T3CODE_ROUTE_";

// Plan routes spend the subscription's own sign-in and need no stored key.
const PLAN_ROUTE_IDS: ReadonlySet<string> = new Set(["plan", "vibe"]);

const routeToken = (routeId: string) => routeId.toUpperCase().replace(/[^A-Z0-9]+/g, "_");

/** Where `variable` is stored for `routeId`, e.g. `T3CODE_ROUTE_INCLUDED_API__OPENAI_API_KEY`. */
export function routeCredentialVariable(routeId: string, variable: string): string {
  return `${ROUTE_CREDENTIAL_PREFIX}${routeToken(routeId)}__${variable}`;
}

/**
 * Every stored route credential leaves every session; only the selected route's come back, under
 * their real names. A real name another route would use is stripped too, so a plan session never
 * inherits that key from the host.
 */
export function routeEnvironment(
  routeId: string | undefined,
  environment: ResolvedProviderInstanceEnvironment,
): BurnRoutes.BurnRouteOverlay {
  const selected =
    routeId === undefined ? undefined : `${ROUTE_CREDENTIAL_PREFIX}${routeToken(routeId)}__`;
  const envOverlay: Record<string, string> = {};
  const strip = new Set<string>();
  for (const variable of environment) {
    if (!variable.name.startsWith(ROUTE_CREDENTIAL_PREFIX)) continue;
    strip.add(variable.name);
    const separator = variable.name.indexOf("__", ROUTE_CREDENTIAL_PREFIX.length);
    const name = separator < 0 ? "" : variable.name.slice(separator + 2);
    if (name.length === 0) continue;
    if (selected !== undefined && variable.name.startsWith(selected))
      envOverlay[name] = variable.value;
    else strip.add(name);
  }
  for (const name of Object.keys(envOverlay)) strip.delete(name);
  return { envOverlay, strip: [...strip] };
}

export const layer = Layer.succeed(BurnRoutes.BurnRouteResolver, {
  resolveRoute: Effect.fn("BurnRouteResolver.resolveRoute")(function* (request) {
    const overlay = routeEnvironment(request.routeId, request.environment);
    if (
      request.routeId !== undefined &&
      !PLAN_ROUTE_IDS.has(request.routeId) &&
      Object.keys(overlay.envOverlay).length === 0
    ) {
      return yield* new BurnRoutes.BurnRouteUnavailableError({
        instanceId: request.instanceId,
        routeId: request.routeId,
        detail: "This route is not set up on this host.",
      });
    }
    return overlay;
  }),
});
