import type { BurnRouteOverlay } from "@t3tools/provider-core/server/burnRoutes";

/** The Codex model provider a thread on a key-backed route uses. */
export const CODEX_ROUTE_PROVIDER_ID = "t3_burn_route";
const OPENAI_API_BASE_URL = "https://api.openai.com/v1";

export interface CodexRouteThreadParams {
  readonly modelProvider: string;
  readonly config: Readonly<Record<string, { readonly [key: string]: string | boolean }>>;
}

/**
 * One app-server serves every thread on an instance, so a route cannot change its process
 * environment. A thread on a key-backed route gets its own model provider carrying the key in its
 * thread config instead: the key never enters the shared process or any thread's shell.
 */
export function codexRouteThreadParams(
  overlay: BurnRouteOverlay | undefined,
): CodexRouteThreadParams | undefined {
  const apiKey = overlay?.envOverlay.OPENAI_API_KEY;
  if (!apiKey) return undefined;
  return {
    modelProvider: CODEX_ROUTE_PROVIDER_ID,
    config: {
      [`model_providers.${CODEX_ROUTE_PROVIDER_ID}`]: {
        name: "OpenAI API",
        base_url: overlay.envOverlay.OPENAI_BASE_URL ?? OPENAI_API_BASE_URL,
        wire_api: "responses",
        requires_openai_auth: false,
        experimental_bearer_token: apiKey,
      },
    },
  };
}

/** The shared app-server keeps none of the variables the instance's route strips. */
export function stripCodexRouteEnvironment(
  environment: NodeJS.ProcessEnv,
  overlay: BurnRouteOverlay | undefined,
): NodeJS.ProcessEnv {
  if (!overlay || overlay.strip.length === 0) return environment;
  const next = { ...environment };
  for (const name of overlay.strip) delete next[name];
  return next;
}
