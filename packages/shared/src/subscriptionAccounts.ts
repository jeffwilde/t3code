import type { CredentialScope } from "@t3tools/contracts";

import { codexAuthorizationRequest, codexCallbackUrl } from "./codexAuthHandoff.ts";

/**
 * Account links for Codex, Claude, and Mistral.
 *
 * A link is identity only: driver, account, and which hosts already hold a
 * session. Tokens stay in the provider home on the host that completed the
 * provider's own sign-in. This module never reads or returns them.
 *
 * Custody is host-local. A shared email is one display row, not a reusable
 * login. `subscriptionHostReady` is true only when that host already reports
 * the subscription account. A missing host still needs its own provider sign-in.
 *
 * - Codex ChatGPT on a phone uses the host's device-code login when that host
 *   advertises `chatgpt-device-code`. The phone opens the verification page and
 *   the user enters the code there. The host keeps the session. A localhost
 *   callback is a different login and is not this remote path. Copying
 *   `auth.json` is not a supported path here.
 * - Codex API key: `codex login --with-api-key` is a different credential.
 *   A host that reports `type: "apiKey"` stays an API-key row.
 * - Claude subscription: the selected host starts unmodified `claude auth login`.
 *   The phone opens that attempt's first-party page in the system browser. If
 *   the page shows a one-time code, the phone's sign-in terminal writes it to
 *   that same host prompt. The app does not redeem the code or store the token. The CLI stores
 *   the session on the host. Another host needs its own sign-in.
 * - Claude API key, Bedrock, and a custom endpoint stay off the subscription row.
 * - Mistral Vibe subscription: when the host reports `type: "vibe_subscription"`
 *   and advertises `browser-auth-delegated`, the phone opens that attempt's
 *   https page. The host checks until sign-in finishes. There is no callback,
 *   and the session stays on the host. A host that reports `type: "api_key"`
 *   is a different connection and does not use this sign-in.
 */

// Sign-in method ids on the wire. Frozen: hosts and clients of different versions match on them.
export const CODEX_DEVICE_CODE_METHOD_ID = "chatgpt-device-code";
export const CLAUDE_HOST_LOGIN_METHOD_ID = "claude-host-login";
export const MISTRAL_VIBE_METHOD_ID = "browser-auth-delegated";

export const SUBSCRIPTION_DRIVERS = ["codex", "claudeAgent", "mistral"] as const;
export type SubscriptionDriver = (typeof SUBSCRIPTION_DRIVERS)[number];

export type SubscriptionRestriction =
  | "codex-host-session"
  | "claude-host-login"
  | "mistral-vibe"
  | "mistral-api-key"
  | "api-key-fallback";

export type SubscriptionKind = "account" | "api-key";

export interface SubscriptionProviderSnapshot {
  readonly environmentId: string;
  readonly environmentLabel: string;
  readonly instanceId: string;
  readonly driver: string;
  readonly displayName?: string | null;
  readonly enabled: boolean;
  readonly installed: boolean;
  readonly auth: {
    readonly status: "authenticated" | "unauthenticated" | "unknown";
    readonly type?: string;
    readonly email?: string;
    readonly label?: string;
    readonly profileId?: string;
  };
}

export interface SubscriptionHostRef {
  readonly environmentId: string;
  readonly environmentLabel: string;
  readonly instanceId: string;
  readonly status: "signed-in" | "missing";
}

export interface SubscriptionAccountLink {
  readonly key: string;
  readonly driver: SubscriptionDriver;
  readonly kind: SubscriptionKind;
  readonly account: string | null;
  readonly label: string;
  /** Where the credential lives; every link this module builds today is `per-host`. */
  readonly custody: CredentialScope;
  readonly restriction: SubscriptionRestriction;
  readonly hosts: readonly SubscriptionHostRef[];
}

const DRIVER_LABEL: Record<SubscriptionDriver, string> = {
  codex: "Codex",
  claudeAgent: "Claude",
  mistral: "Mistral",
};

/** The phone starts this method only when the selected host advertises it. */
export function codexSignInMethodId(methodIds: readonly string[]): string | undefined {
  return methodIds.includes(CODEX_DEVICE_CODE_METHOD_ID) ? CODEX_DEVICE_CODE_METHOD_ID : undefined;
}

/** The phone starts Claude's host CLI only when that host advertises it. */
export function claudeSignInMethodId(methodIds: readonly string[]): string | undefined {
  return methodIds.includes(CLAUDE_HOST_LOGIN_METHOD_ID) ? CLAUDE_HOST_LOGIN_METHOD_ID : undefined;
}

/** The phone opens Mistral AI Studio only when the selected host advertises it. */
export function mistralSignInMethodId(methodIds: readonly string[]): string | undefined {
  return methodIds.includes(MISTRAL_VIBE_METHOD_ID) ? MISTRAL_VIBE_METHOD_ID : undefined;
}

export function isSubscriptionDriver(driver: string): driver is SubscriptionDriver {
  return (SUBSCRIPTION_DRIVERS as readonly string[]).includes(driver);
}

/** API-key and custom-endpoint logins are not subscription accounts. */
export function isApiKeyAuth(type: string | undefined): boolean {
  if (!type) return false;
  return (
    /api[_-]?key/i.test(type) ||
    type === "customEndpoint" ||
    type === "bedrock" ||
    type === "env_var"
  );
}

export function subscriptionAccountLinks(
  providers: readonly SubscriptionProviderSnapshot[],
): readonly SubscriptionAccountLink[] {
  const byDriver = new Map<SubscriptionDriver, SubscriptionProviderSnapshot[]>();
  for (const provider of providers) {
    if (!isSubscriptionDriver(provider.driver)) continue;
    const group = byDriver.get(provider.driver) ?? [];
    group.push(provider);
    byDriver.set(provider.driver, group);
  }
  const links: SubscriptionAccountLink[] = [];
  for (const driver of SUBSCRIPTION_DRIVERS) {
    const group = byDriver.get(driver);
    if (!group) continue;
    links.push(...linksForDriver(driver, group));
  }
  return links;
}

function linksForDriver(
  driver: SubscriptionDriver,
  providers: readonly SubscriptionProviderSnapshot[],
): readonly SubscriptionAccountLink[] {
  if (driver === "mistral") {
    // Only an instance signed in with a key holds one; an off or unknown instance is the Vibe agent.
    const apiKeys = providers.filter((provider) => isApiKeyAuth(provider.auth.type));
    const subscription = providers.filter((provider) => !isApiKeyAuth(provider.auth.type));
    return [
      ...accountLinks(driver, subscription, "mistral-vibe"),
      ...apiKeys.map((provider) =>
        link({
          key: `mistral:api-key:${provider.environmentId}:${provider.instanceId}`,
          driver,
          kind: "api-key",
          account: accountIdentity(provider),
          restriction: "mistral-api-key",
          hosts: [
            hostRef(provider, provider.auth.status === "authenticated" ? "signed-in" : "missing"),
          ],
        }),
      ),
    ];
  }
  return accountLinks(driver, providers, restrictionFor(driver));
}

function accountLinks(
  driver: SubscriptionDriver,
  providers: readonly SubscriptionProviderSnapshot[],
  subscriptionRestriction: SubscriptionRestriction,
): readonly SubscriptionAccountLink[] {
  const accounts = new Map<string, SubscriptionProviderSnapshot[]>();
  const missing: SubscriptionProviderSnapshot[] = [];
  for (const provider of providers) {
    if (isApiKeyAuth(provider.auth.type)) {
      accounts.set(`api-key:${provider.environmentId}:${provider.instanceId}`, [provider]);
      continue;
    }
    if (provider.auth.status !== "authenticated") {
      missing.push(provider);
      continue;
    }
    const identity = accountIdentity(provider);
    const key = identity
      ? `shared:${identity.toLowerCase()}`
      : `host:${provider.environmentId}:${provider.instanceId}`;
    const group = accounts.get(key) ?? [];
    group.push(provider);
    accounts.set(key, group);
  }
  const shared = [...accounts.keys()].filter((key) => key.startsWith("shared:"));
  const links = [...accounts.entries()].map(([key, group]) => {
    const apiKey = key.startsWith("api-key:");
    const identity = apiKey || key.startsWith("host:") ? null : accountIdentity(group[0]!);
    return link({
      key: `${driver}:${key}`,
      driver,
      kind: apiKey ? "api-key" : "account",
      account: identity,
      restriction: apiKey ? "api-key-fallback" : subscriptionRestriction,
      hosts: group.map((provider) => hostRef(provider, "signed-in")),
    });
  });
  if (missing.length === 0) return sortLinks(links);
  if (shared.length === 1) {
    const only = links.find((entry) => entry.key.includes(":shared:"));
    if (only) {
      return sortLinks([
        {
          ...only,
          hosts: [...only.hosts, ...missing.map((provider) => hostRef(provider, "missing"))].sort(
            compareHosts,
          ),
        },
        ...links.filter((entry) => entry !== only),
      ]);
    }
  }
  if (shared.length === 0) {
    links.push(
      link({
        key: `${driver}:account:missing`,
        driver,
        kind: "account",
        account: null,
        restriction: subscriptionRestriction,
        hosts: missing.map((provider) => hostRef(provider, "missing")),
      }),
    );
    return sortLinks(links);
  }
  for (const provider of missing) {
    links.push(
      link({
        key: `${driver}:account:missing:${provider.environmentId}:${provider.instanceId}`,
        driver,
        kind: "account",
        account: null,
        restriction: subscriptionRestriction,
        hosts: [hostRef(provider, "missing")],
      }),
    );
  }
  return sortLinks(links);
}

function restrictionFor(driver: SubscriptionDriver): SubscriptionRestriction {
  if (driver === "claudeAgent") return "claude-host-login";
  if (driver === "mistral") return "mistral-vibe";
  return "codex-host-session";
}

function accountIdentity(provider: SubscriptionProviderSnapshot): string | null {
  const email = provider.auth.email?.trim();
  if (email) return email;
  const profileId = provider.auth.profileId?.trim();
  if (profileId) return profileId;
  return null;
}

function hostRef(
  provider: SubscriptionProviderSnapshot,
  status: SubscriptionHostRef["status"],
): SubscriptionHostRef {
  return {
    environmentId: provider.environmentId,
    environmentLabel: provider.environmentLabel,
    instanceId: provider.instanceId,
    status,
  };
}

function link(input: {
  readonly key: string;
  readonly driver: SubscriptionDriver;
  readonly kind: SubscriptionKind;
  readonly account: string | null;
  readonly restriction: SubscriptionRestriction;
  readonly hosts: readonly SubscriptionHostRef[];
}): SubscriptionAccountLink {
  return {
    key: input.key,
    driver: input.driver,
    kind: input.kind,
    account: input.account,
    label: DRIVER_LABEL[input.driver],
    custody: "per-host",
    restriction: input.restriction,
    hosts: [...input.hosts].sort(compareHosts),
  };
}

function compareHosts(left: SubscriptionHostRef, right: SubscriptionHostRef): number {
  return (
    left.environmentLabel.localeCompare(right.environmentLabel) ||
    left.instanceId.localeCompare(right.instanceId)
  );
}

function sortLinks(links: readonly SubscriptionAccountLink[]): readonly SubscriptionAccountLink[] {
  return [...links].sort(
    (left, right) =>
      left.label.localeCompare(right.label) ||
      (left.account ?? "").localeCompare(right.account ?? "") ||
      left.key.localeCompare(right.key),
  );
}

/** The host already holds this subscription account, so work there must not prompt again. */
export function subscriptionHostReady(
  links: readonly SubscriptionAccountLink[],
  input: {
    readonly driver: string;
    readonly environmentId: string;
    readonly account?: string | null;
  },
): boolean {
  return links.some(
    (link) =>
      link.kind === "account" &&
      link.driver === input.driver &&
      (input.account == null || link.account?.toLowerCase() === input.account.toLowerCase()) &&
      link.hosts.some(
        (host) => host.environmentId === input.environmentId && host.status === "signed-in",
      ),
  );
}

export type SubscriptionSignInStep =
  | { readonly step: "idle" }
  | { readonly step: "starting" }
  | { readonly step: "browser"; readonly url: string; readonly capture: "loopback" | "external" }
  | { readonly step: "device-code"; readonly url: string; readonly userCode: string }
  | { readonly step: "api-key" }
  | { readonly step: "host-local"; readonly restriction: SubscriptionRestriction }
  | { readonly step: "verifying" }
  | { readonly step: "succeeded" }
  | { readonly step: "cancelled" }
  | { readonly step: "expired" }
  | { readonly step: "failed" };

export function subscriptionSignInStep(input: {
  readonly driver: string;
  readonly phase:
    | "idle"
    | "starting"
    | "waiting"
    | "verifying"
    | "succeeded"
    | "failed"
    | "cancelled"
    | null;
  readonly message: string | null;
  readonly authorizationUrl: string | null;
  readonly interaction:
    | { readonly type: "browser"; readonly url: string; readonly acceptsCallback?: boolean }
    | { readonly type: "deviceCode"; readonly url: string; readonly userCode: string }
    | { readonly type: "terminal"; readonly output: string }
    | { readonly type: "credentials" }
    | null;
}): SubscriptionSignInStep {
  if (input.phase === "cancelled") return { step: "cancelled" };
  if (input.phase === "failed") {
    if (input.message === "Sign-in cancelled.") return { step: "cancelled" };
    return /expired/i.test(input.message ?? "") ? { step: "expired" } : { step: "failed" };
  }
  if (input.phase === "verifying") return { step: "verifying" };
  if (input.phase === "succeeded") return { step: "succeeded" };
  const interaction = input.interaction;
  if (interaction?.type === "deviceCode") {
    return { step: "device-code", url: interaction.url, userCode: interaction.userCode };
  }
  if (interaction?.type === "credentials") return { step: "api-key" };
  if (interaction?.type === "terminal") {
    const url = providerSignInUrl(interaction.output);
    if (url) return { step: "browser", url, capture: "external" };
    return {
      step: "host-local",
      restriction:
        input.driver === "mistral" ? "mistral-api-key" : restrictionForDriver(input.driver),
    };
  }
  const authorizationUrl =
    interaction?.type === "browser" ? interaction.url : input.authorizationUrl;
  if (authorizationUrl) {
    return {
      step: "browser",
      url: authorizationUrl,
      capture: isLoopbackProviderAuthorization(authorizationUrl) ? "loopback" : "external",
    };
  }
  if (input.phase === "starting") return { step: "starting" };
  if (input.driver === "claudeAgent") {
    return { step: "host-local", restriction: "claude-host-login" };
  }
  if (input.driver === "mistral") return { step: "api-key" };
  return { step: "idle" };
}

function restrictionForDriver(driver: string): SubscriptionRestriction {
  if (driver === "claudeAgent") return "claude-host-login";
  if (driver === "mistral") return "mistral-vibe";
  return "codex-host-session";
}

export function isLoopbackProviderAuthorization(authorizationUrl: string): boolean {
  try {
    codexAuthorizationRequest(authorizationUrl);
    return true;
  } catch {
    return false;
  }
}

const CLAUDE_SIGN_IN_HOSTS = new Set([
  "claude.ai",
  "www.claude.ai",
  "claude.com",
  "www.claude.com",
  "platform.claude.com",
]);

/**
 * An https page the phone may open for the selected host's Claude Code login.
 * The one-time code, when the page shows one, goes back to that same host
 * prompt. This does not accept a token or a callback.
 */
export function claudeBrowserSignInUrl(value: string): string | undefined {
  try {
    const url = new URL(value.trim());
    if (url.protocol !== "https:" || url.username || url.password) return undefined;
    if (!CLAUDE_SIGN_IN_HOSTS.has(url.hostname.toLowerCase())) return undefined;
    return url.toString();
  } catch {
    return undefined;
  }
}

/** One https sign-in page from provider output. Several or none is not a guess. */
export function providerSignInUrl(output: string): string | undefined {
  const text = output.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, "");
  const matches = text.match(/https:\/\/[^\s<>"']+/g) ?? [];
  const urls = [...new Set(matches.map((value) => value.replace(/[),.;]+$/g, "")))];
  if (urls.length !== 1) return undefined;
  try {
    const url = new URL(urls[0]!);
    if (url.protocol !== "https:" || url.username || url.password) return undefined;
    return url.toString();
  } catch {
    return undefined;
  }
}

/**
 * Decide what an in-app page load may do. A matching provider loopback redirect
 * is returned to the selected host. Other https pages load. Everything else stops.
 */
export function providerSignInNavigation(
  authorizationUrl: string,
  navigationUrl: string,
):
  | { readonly action: "complete"; readonly callbackUrl: string }
  | { readonly action: "allow" }
  | { readonly action: "block" } {
  const callback = loopbackCallbackFromNavigation(authorizationUrl, navigationUrl);
  if (callback) return { action: "complete", callbackUrl: callback };
  try {
    const url = new URL(navigationUrl);
    if (url.protocol === "https:" && !url.username && !url.password) return { action: "allow" };
  } catch {
    return { action: "block" };
  }
  return { action: "block" };
}

export function loopbackCallbackFromNavigation(
  authorizationUrl: string,
  navigationUrl: string,
): string | undefined {
  try {
    const request = codexAuthorizationRequest(authorizationUrl);
    return codexCallbackUrl(navigationUrl, request.redirectUri, request.state).toString();
  } catch {
    return undefined;
  }
}
