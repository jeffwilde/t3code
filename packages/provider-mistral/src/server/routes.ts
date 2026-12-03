import type { ProviderBurnRoute, ServerProviderUsageLimits } from "@t3tools/contracts";

import type { MistralSettings } from "../settings.ts";
import { VIBE_DELEGATED_AUTH_METHOD } from "./vibeAuthContract.ts";

export const MISTRAL_VIBE_ROUTE = "vibe";
export const MISTRAL_API_ROUTE = "api";
/** Same id as `STUDIO_API_KEY_METHOD`, kept here so routes do not import the auth flow. */
const STUDIO_METHOD = "studio-api-key";
/**
 * Whether a thread's own `routeId` reaches the Vibe spawn. False until provider-acp passes the
 * selection (change request w5-001): until then only the instance default applies, so W6's rule
 * (selectable only once the spawn applies the route) keeps both routes unselectable.
 */
export const MISTRAL_THREAD_ROUTES_APPLIED = false;

export interface MistralRouteInput {
  readonly allowance: MistralSettings["allowance"];
  readonly vibeSignedIn: boolean;
  readonly studioKey: boolean;
  readonly windowIds: ReadonlyArray<string>;
}

/**
 * One Mistral subscription pays two ways: the Vibe & Studio plan (`vibe_budget`) and the API
 * allowance bundled with it (`api_budget`), which a Studio API key spends. A Vibe connection
 * offers both per thread; an API connection publishes models for another harness, which picks.
 */
export function mistralBurnRoutes(input: MistralRouteInput): ReadonlyArray<ProviderBurnRoute> {
  const windows = (id: string) => input.windowIds.filter((windowId) => windowId === id);
  const api: ProviderBurnRoute = {
    id: MISTRAL_API_ROUTE,
    kind: input.allowance === "api" ? "via-harness" : "included-api",
    label: "API allowance",
    windowIds: windows(MISTRAL_API_ROUTE),
    setup: input.studioKey ? { state: "ready" } : { state: "needs-setup", methodId: STUDIO_METHOD },
    credentialScope: "fleet-replicable",
    selectable: MISTRAL_THREAD_ROUTES_APPLIED && input.allowance === "vibe" && input.studioKey,
  };
  if (input.allowance === "api") return [api];
  return [
    {
      id: MISTRAL_VIBE_ROUTE,
      kind: "plan",
      label: "Vibe allowance",
      windowIds: windows(MISTRAL_VIBE_ROUTE),
      setup: input.vibeSignedIn
        ? { state: "ready" }
        : { state: "needs-setup", methodId: VIBE_DELEGATED_AUTH_METHOD },
      credentialScope: "fleet-replicable",
      selectable: MISTRAL_THREAD_ROUTES_APPLIED && input.vibeSignedIn,
    },
    api,
  ];
}

export function withMistralRoutes(
  usageLimits: ServerProviderUsageLimits | undefined,
  input: Omit<MistralRouteInput, "windowIds">,
): ServerProviderUsageLimits | undefined {
  if (usageLimits === undefined) return undefined;
  const routes = mistralBurnRoutes({
    ...input,
    windowIds: usageLimits.windows.map((window) => window.id),
  });
  return { ...usageLimits, routes: [...routes] };
}

/** The route a thread spends: its selection, else the instance default, else the allowance's. */
export function resolveMistralRoute(
  selected: string | undefined,
  defaultRouteId: string | undefined,
  allowance: MistralSettings["allowance"],
): string {
  return (
    selected ?? defaultRouteId ?? (allowance === "api" ? MISTRAL_API_ROUTE : MISTRAL_VIBE_ROUTE)
  );
}
