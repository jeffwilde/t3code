import type { useGT } from "gt-react-native";

type Gt = ReturnType<typeof useGT>;

const PLAN_ROUTES: ReadonlySet<string> = new Set(["plan", "vibe"]);
const API_ROUTES: ReadonlySet<string> = new Set(["api", "included-api"]);

/** The plan each provider's allowance comes with. */
const PLAN_NAME: Readonly<Record<string, string>> = {
  claudeAgent: "Claude",
  codex: "ChatGPT",
  mistral: "Vibe",
};

/**
 * What a way to pay is, in the two words every provider shares: its subscription plan's
 * allowance, or pay-as-you-go API credit. Anything else keeps the host's own name for it.
 */
export function routeName(
  driver: string,
  route: { readonly id: string; readonly label: string },
  gt: Gt,
): string {
  if (API_ROUTES.has(route.id)) return gt`API credit`;
  const plan = PLAN_NAME[driver];
  if (PLAN_ROUTES.has(route.id) && plan !== undefined) return gt`${{ plan }} plan allowance`;
  return route.label;
}

/** What the agent is paying with now, as one short sentence. */
export function routeInUseText(
  driver: string,
  route: { readonly id: string; readonly label: string },
  gt: Gt,
): string {
  if (API_ROUTES.has(route.id)) return gt`Uses API credit`;
  const plan = PLAN_NAME[driver];
  if (PLAN_ROUTES.has(route.id) && plan !== undefined)
    return gt`Uses your ${{ plan }} plan allowance`;
  return gt`Uses ${{ route: route.label }}`;
}
