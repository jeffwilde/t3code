import type { BurnRouteOverlay } from "@t3tools/provider-core/server/burnRoutes";

/**
 * The environment one Claude session spawns with on its route: the route's overlay over the
 * instance environment, then the route's strips, which are never skipped.
 */
export function applyBurnRouteOverlay(
  environment: NodeJS.ProcessEnv,
  overlay: BurnRouteOverlay,
): NodeJS.ProcessEnv {
  if (Object.keys(overlay.envOverlay).length === 0 && overlay.strip.length === 0)
    return environment;
  const next: NodeJS.ProcessEnv = { ...environment, ...overlay.envOverlay };
  for (const name of overlay.strip) delete next[name];
  return next;
}
