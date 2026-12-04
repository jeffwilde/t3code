/**
 * Wire contract for Mistral Vibe 3.1.5 (`vibe-acp`), from the installed agent.
 *
 * Sign-in is ACP `authenticate` on method `browser-auth-delegated`. The client
 * sends the action in `_meta`. Vibe copies `_meta` into the handler arguments.
 * Start returns `attemptId`, `expiresAt`, and `signInUrl` under
 * `_meta["browser-auth-delegated"]`. Complete polls that attempt.
 *
 * Vibe 3.1.5 has no cancel action. Closing the `vibe-acp` process abandons the
 * attempt. A browser denial is the message "Browser sign-in was denied."
 * Expiry is "Browser sign-in expired." or "Browser sign-in timed out."
 *
 * `auth/status` is the extension method `_auth/status`. `os_keyring` and
 * `vibe_home_env_file` are the Vibe & Studio subscription credential. `process_env`
 * is a direct API key in the environment, which Vibe prefers over the subscription.
 * This connector strips `MISTRAL_API_KEY` before it starts `vibe-acp`.
 *
 * A turn cancel is ACP `session/cancel`. Vibe answers the open prompt with
 * `stopReason` `cancelled`. Session continuity is `session/load` (`loadSession`).
 */
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";

export const VIBE_ACP_COMMAND = "vibe-acp";
export const VIBE_RUNTIME_PACKAGE = "mistral-vibe";
export const VIBE_DELEGATED_AUTH_METHOD = "browser-auth-delegated";
export const VIBE_AUTH_STATUS_METHOD = "_auth/status";
export const VIBE_AUTH_SIGN_OUT_METHOD = "_auth/signOut";
export const VIBE_CANCEL_STOP_REASON = "cancelled";
export const VIBE_SIGN_IN_EXPIRED = "Sign-in expired. Start again.";
export const VIBE_SIGN_IN_CANCELLED = "Sign-in cancelled.";
export const VIBE_SIGN_IN_FAILED = "Mistral Vibe could not finish sign-in.";
export const VIBE_SIGN_IN_RATE_LIMITED =
  "Mistral is limiting sign-in requests right now. Try again in a few minutes.";

export const VIBE_CLIENT_CAPABILITIES_META = {
  "browser-auth-delegated": true,
} as const;

const DELEGATED_META_KEY = "browser-auth-delegated";

/** Route keys (`T3CODE_ROUTE_*`) reach a session only through the burn-route resolver. */
export function vibeRuntimeEnvironment(environment: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const next = { ...environment };
  delete next.MISTRAL_API_KEY;
  for (const name of Object.keys(next)) if (name.startsWith("T3CODE_ROUTE_")) delete next[name];
  return next;
}

export function delegatedAuthStartParams(): {
  readonly methodId: typeof VIBE_DELEGATED_AUTH_METHOD;
  readonly _meta: { readonly action: "start"; readonly signInTarget: "mistral" };
} {
  return {
    methodId: VIBE_DELEGATED_AUTH_METHOD,
    _meta: { action: "start", signInTarget: "mistral" },
  };
}

export function delegatedAuthCompleteParams(attemptId: string): {
  readonly methodId: typeof VIBE_DELEGATED_AUTH_METHOD;
  readonly _meta: { readonly action: "complete"; readonly attemptId: string };
} {
  return {
    methodId: VIBE_DELEGATED_AUTH_METHOD,
    _meta: { action: "complete", attemptId },
  };
}

export type VibeAuthStateKind =
  | "signed_out"
  | "auth_not_required"
  | "os_keyring"
  | "vibe_home_env_file"
  | "process_env"
  | "unsupported_provider";

export interface VibeAuthStatusReport {
  readonly authenticated: boolean;
  readonly authState: VibeAuthStateKind | (string & {});
  readonly signOutAvailable: boolean;
  readonly customDomain: string | null;
  readonly customDomainLocked: boolean;
  readonly configError: string | null;
}

export type VibeCredentialSource =
  | {
      readonly kind: "subscription";
      readonly store: "os_keyring" | "vibe_home_env_file";
      readonly signOutAvailable: boolean;
    }
  | { readonly kind: "signed_out" }
  | { readonly kind: "process_api_key" }
  | { readonly kind: "unsupported"; readonly detail: string }
  | { readonly kind: "unreadable"; readonly detail: string };

export type VibeSignInStart = {
  readonly state: "started";
  readonly attemptId: string;
  readonly expiresAt: string;
  readonly signInUrl: string;
};

export type VibeSignInTerminal =
  | { readonly state: "succeeded" }
  | { readonly state: "expired"; readonly detail: typeof VIBE_SIGN_IN_EXPIRED }
  | { readonly state: "cancelled"; readonly detail: typeof VIBE_SIGN_IN_CANCELLED }
  | { readonly state: "failed"; readonly detail: string };

function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function nestedMeta(payload: unknown): Record<string, unknown> | undefined {
  const body = record(payload);
  if (!body) return undefined;
  return record(body._meta) ?? record(body.field_meta) ?? record(body.result);
}

function delegatedFields(payload: unknown): Record<string, unknown> | undefined {
  const meta = nestedMeta(payload) ?? record(payload);
  if (!meta) return undefined;
  return record(meta[DELEGATED_META_KEY]) ?? record(meta);
}

function httpUrl(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return /^https?:\/\//i.test(trimmed) && trimmed.length <= 16_384 ? trimmed : undefined;
}

export function parseDelegatedAuthStart(payload: unknown): VibeSignInStart | VibeSignInTerminal {
  const fields = delegatedFields(payload);
  const attemptId = fields?.attemptId;
  const expiresAt = fields?.expiresAt;
  const signInUrl = httpUrl(fields?.signInUrl);
  const expiresAtInstant = typeof expiresAt === "string" ? DateTime.make(expiresAt) : Option.none();
  if (typeof attemptId !== "string" || attemptId.trim().length === 0 || attemptId.length > 128) {
    return { state: "failed", detail: VIBE_SIGN_IN_FAILED };
  }
  if (Option.isNone(expiresAtInstant)) {
    return { state: "failed", detail: VIBE_SIGN_IN_FAILED };
  }
  if (!signInUrl) return { state: "failed", detail: VIBE_SIGN_IN_FAILED };
  return {
    state: "started",
    attemptId: attemptId.trim(),
    expiresAt: DateTime.formatIso(expiresAtInstant.value),
    signInUrl,
  };
}

export function parseDelegatedAuthComplete(payload: unknown): VibeSignInTerminal {
  const fields = delegatedFields(payload);
  return fields?.status === "completed"
    ? { state: "succeeded" }
    : { state: "failed", detail: VIBE_SIGN_IN_FAILED };
}

/**
 * Vibe's own wording when one poll of its sign-in status failed: the attempt itself may still
 * finish, so the host asks again until the flow's deadline.
 */
export function isTransientVibeStatusError(detail: string): boolean {
  return /status could not be retrieved/i.test(detail) || detail === VIBE_SIGN_IN_RATE_LIMITED;
}

/** Mistral answered 429: its sign-in endpoints are rate limited, so asking again later may work. */
export function isVibeRateLimited(text: string): boolean {
  return /\b429\b|too many requests|rate[ _-]?limit/i.test(text);
}

/**
 * Vibe's wording when trading the approved browser sign-in for a key failed. Mistral rate limits
 * that exchange, so a later try of the same attempt can still succeed.
 */
export function isVibeExchangeFailure(detail: string): boolean {
  return /exchange browser sign-in/i.test(detail);
}

/** Whether the last lines of Vibe's own log show a 429 from Mistral (Vibe's error omits it). */
export function vibeLogShowsRateLimit(log: string): boolean {
  return log
    .split("\n")
    .slice(-20)
    .some((line) => /status_code=429/.test(line) || /too many requests/i.test(line));
}

export function classifyVibeAuthError(message: string): VibeSignInTerminal {
  const text = message.trim();
  if (isVibeRateLimited(text)) {
    return { state: "failed", detail: VIBE_SIGN_IN_RATE_LIMITED };
  }
  if (/expired|timed out/i.test(text)) {
    return { state: "expired", detail: VIBE_SIGN_IN_EXPIRED };
  }
  if (/denied|cancel/i.test(text)) {
    return { state: "cancelled", detail: VIBE_SIGN_IN_CANCELLED };
  }
  if (text.length === 0 || /api[_-]?key|bearer\s+\S+|sk-/i.test(text)) {
    return { state: "failed", detail: VIBE_SIGN_IN_FAILED };
  }
  return { state: "failed", detail: text.slice(0, 240) };
}

export function parseVibeAuthStatus(payload: unknown): VibeAuthStatusReport | undefined {
  const body = record(payload);
  const report = record(body?.result) ?? body;
  if (!report || typeof report.authenticated !== "boolean") return undefined;
  if (typeof report.authState !== "string" || report.authState.trim().length === 0)
    return undefined;
  return {
    authenticated: report.authenticated,
    authState: report.authState,
    signOutAvailable: report.signOutAvailable === true,
    customDomain: typeof report.customDomain === "string" ? report.customDomain : null,
    customDomainLocked: report.customDomainLocked === true,
    configError: typeof report.configError === "string" ? report.configError : null,
  };
}

export function classifyVibeCredential(report: VibeAuthStatusReport): VibeCredentialSource {
  switch (report.authState) {
    case "os_keyring":
      return {
        kind: "subscription",
        store: "os_keyring",
        signOutAvailable: report.signOutAvailable,
      };
    case "vibe_home_env_file":
      return {
        kind: "subscription",
        store: "vibe_home_env_file",
        signOutAvailable: report.signOutAvailable,
      };
    case "signed_out":
      return { kind: "signed_out" };
    case "process_env":
      return { kind: "process_api_key" };
    case "auth_not_required":
      return {
        kind: "unsupported",
        detail: "The active Vibe provider does not use Mistral account sign-in.",
      };
    case "unsupported_provider":
      return {
        kind: "unsupported",
        detail: "Vibe cannot sign this provider out or in through Mistral AI Studio.",
      };
    default:
      return { kind: "unreadable", detail: "Mistral Vibe returned an unknown sign-in state." };
  }
}

export function vibeAuthMethodsAdvertised(payload: unknown): boolean {
  const body = record(payload);
  const result = record(body?.result) ?? body;
  const methods = result?.authMethods ?? result?.auth_methods;
  if (!Array.isArray(methods)) return false;
  return methods.some((method) => {
    const entry = record(method);
    return (
      entry?.id === VIBE_DELEGATED_AUTH_METHOD || entry?.methodId === VIBE_DELEGATED_AUTH_METHOD
    );
  });
}
