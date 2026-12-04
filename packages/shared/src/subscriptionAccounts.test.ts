import { describe, expect, it } from "vite-plus/test";

import {
  claudeBrowserSignInUrl,
  claudeSignInMethodId,
  codexSignInMethodId,
  isApiKeyAuth,
  isLoopbackProviderAuthorization,
  mistralSignInMethodId,
  providerSignInNavigation,
  providerSignInUrl,
  subscriptionAccountLinks,
  subscriptionHostReady,
  subscriptionSignInStep,
  type SubscriptionProviderSnapshot,
} from "./subscriptionAccounts.ts";

const STATE = "s".repeat(32);
const CHALLENGE = "a".repeat(43);
const REDIRECT = "http://127.0.0.1:54321/auth/callback";

function authorizationUrl() {
  const url = new URL("https://auth.openai.com/api/accounts/authorize");
  url.search = new URLSearchParams({
    client_id: "dynamic_agent_client",
    response_type: "code",
    redirect_uri: REDIRECT,
    scope: "openid profile email",
    resource: "https://api.openai.com",
    state: STATE,
    nonce: "n".repeat(32),
    code_challenge_method: "S256",
    code_challenge: CHALLENGE,
  }).toString();
  return url.toString();
}

function provider(
  patch: Partial<SubscriptionProviderSnapshot> &
    Pick<SubscriptionProviderSnapshot, "environmentId" | "driver">,
): SubscriptionProviderSnapshot {
  return {
    environmentLabel: patch.environmentLabel ?? patch.environmentId,
    instanceId: patch.instanceId ?? patch.driver,
    displayName: patch.displayName ?? null,
    enabled: patch.enabled ?? true,
    installed: patch.installed ?? true,
    auth: patch.auth ?? { status: "unauthenticated" },
    ...patch,
  };
}

describe("subscription account links", () => {
  it("keeps one row for the same account on two hosts and does not copy secrets", () => {
    const secret = "sk-live-should-not-leak";
    const hosts = [
      provider({
        environmentId: "host-a",
        environmentLabel: "Host A",
        driver: "codex",
        auth: { status: "authenticated", email: "Ada@Example.com", accessToken: secret } as never,
      }),
      provider({
        environmentId: "host-b",
        environmentLabel: "Host B",
        driver: "codex",
        auth: { status: "authenticated", email: "ada@example.com" },
      }),
    ];
    const first = subscriptionAccountLinks(hosts);
    const second = subscriptionAccountLinks(hosts);
    expect(second).toEqual(first);
    expect(first).toHaveLength(1);
    expect(first[0]).toMatchObject({
      driver: "codex",
      kind: "account",
      account: "Ada@Example.com",
      custody: "per-host",
      restriction: "codex-host-session",
    });
    expect(first[0]?.hosts.map((host) => host.status)).toEqual(["signed-in", "signed-in"]);
    expect(JSON.stringify(first)).not.toContain(secret);
    expect(subscriptionHostReady(first, { driver: "codex", environmentId: "host-a" })).toBe(true);
    expect(
      subscriptionHostReady(first, {
        driver: "codex",
        environmentId: "host-b",
        account: "ada@example.com",
      }),
    ).toBe(true);
  });

  it("shows a missing host on the one linked account", () => {
    const links = subscriptionAccountLinks([
      provider({
        environmentId: "host-a",
        environmentLabel: "Host A",
        driver: "codex",
        auth: { status: "authenticated", email: "ada@example.com" },
      }),
      provider({
        environmentId: "host-b",
        environmentLabel: "Host B",
        driver: "codex",
        auth: { status: "unauthenticated" },
      }),
    ]);
    expect(links).toHaveLength(1);
    expect(links[0]?.hosts.map((host) => [host.environmentId, host.status])).toEqual([
      ["host-a", "signed-in"],
      ["host-b", "missing"],
    ]);
    expect(subscriptionHostReady(links, { driver: "codex", environmentId: "host-b" })).toBe(false);
  });

  it("does not attach an unsigned host to every subscription when several exist", () => {
    const links = subscriptionAccountLinks([
      provider({
        environmentId: "host-a",
        environmentLabel: "Host A",
        driver: "codex",
        instanceId: "codex",
        auth: { status: "authenticated", email: "ada@example.com" },
      }),
      provider({
        environmentId: "host-c",
        environmentLabel: "Host C",
        driver: "codex",
        instanceId: "codex-work",
        auth: { status: "authenticated", email: "work@example.com" },
      }),
      provider({
        environmentId: "host-d",
        environmentLabel: "Host D",
        driver: "codex",
        instanceId: "codex",
        auth: { status: "unauthenticated" },
      }),
    ]);
    expect(links.filter((link) => link.account === "ada@example.com")[0]?.hosts).toEqual([
      expect.objectContaining({ environmentId: "host-a", status: "signed-in" }),
    ]);
    expect(links.filter((link) => link.account === "work@example.com")[0]?.hosts).toEqual([
      expect.objectContaining({ environmentId: "host-c", status: "signed-in" }),
    ]);
    const unsigned = links.find((link) => link.account === null);
    expect(unsigned?.hosts).toEqual([
      expect.objectContaining({ environmentId: "host-d", status: "missing" }),
    ]);
    expect(
      links.filter((link) => link.hosts.some((host) => host.environmentId === "host-d")),
    ).toHaveLength(1);
  });

  it("keeps an API key off the subscription account", () => {
    expect(isApiKeyAuth("api_key")).toBe(true);
    expect(isApiKeyAuth("apiKey")).toBe(true);
    expect(isApiKeyAuth("pro")).toBe(false);
    const links = subscriptionAccountLinks([
      provider({
        environmentId: "host-a",
        driver: "claudeAgent",
        auth: { status: "authenticated", email: "ada@example.com", type: "pro" },
      }),
      provider({
        environmentId: "host-a",
        driver: "claudeAgent",
        instanceId: "claude-api",
        auth: { status: "authenticated", email: "ada@example.com", type: "apiKey" },
      }),
      provider({
        environmentId: "host-a",
        driver: "codex",
        instanceId: "codex-api",
        auth: { status: "authenticated", email: "ada@example.com", type: "apiKey" },
      }),
      provider({
        environmentId: "host-a",
        driver: "mistral",
        instanceId: "mistral",
        auth: { status: "authenticated", type: "api_key", label: "Team" },
      }),
    ]);
    expect(
      links.find((link) => link.driver === "claudeAgent" && link.kind === "account"),
    ).toMatchObject({
      account: "ada@example.com",
      restriction: "claude-host-login",
    });
    expect(
      links.find((link) => link.kind === "api-key" && link.driver === "claudeAgent"),
    ).toMatchObject({
      restriction: "api-key-fallback",
    });
    expect(links.find((link) => link.driver === "codex")).toMatchObject({
      kind: "api-key",
      restriction: "api-key-fallback",
      account: null,
    });
    expect(links.find((link) => link.driver === "mistral")).toMatchObject({
      kind: "api-key",
      restriction: "mistral-api-key",
      custody: "per-host",
    });
    expect(subscriptionHostReady(links, { driver: "mistral", environmentId: "host-a" })).toBe(
      false,
    );
  });

  it("keeps a Vibe subscription on the account row and an API key off it", () => {
    const links = subscriptionAccountLinks([
      provider({
        environmentId: "host-a",
        environmentLabel: "Host A",
        driver: "mistral",
        instanceId: "mistral",
        auth: {
          status: "authenticated",
          type: "vibe_subscription",
          email: "ada@example.com",
          label: "Mistral Vibe account",
        },
      }),
      provider({
        environmentId: "host-b",
        environmentLabel: "Host B",
        driver: "mistral",
        instanceId: "mistral",
        auth: { status: "unauthenticated", type: "vibe_subscription" },
      }),
      provider({
        environmentId: "host-a",
        environmentLabel: "Host A",
        driver: "mistral",
        instanceId: "mistral-api",
        auth: { status: "authenticated", type: "api_key", email: "ada@example.com", label: "Team" },
      }),
      provider({
        environmentId: "host-c",
        environmentLabel: "Host C",
        driver: "mistral",
        instanceId: "mistral",
        auth: { status: "unknown" },
      }),
    ]);
    expect(
      links.find((link) => link.kind === "account" && link.driver === "mistral"),
    ).toMatchObject({
      account: "ada@example.com",
      restriction: "mistral-vibe",
      custody: "per-host",
      hosts: [
        expect.objectContaining({ environmentId: "host-a", status: "signed-in" }),
        expect.objectContaining({ environmentId: "host-b", status: "missing" }),
        expect.objectContaining({ environmentId: "host-c", status: "missing" }),
      ],
    });
    // An instance with no key, such as one turned off, is never called an API key.
    const apiKeys = links.filter((link) => link.driver === "mistral" && link.kind === "api-key");
    expect(apiKeys).toHaveLength(1);
    expect(apiKeys.every((link) => link.restriction === "mistral-api-key")).toBe(true);
    expect(apiKeys.some((link) => link.hosts.some((host) => host.environmentId === "host-b"))).toBe(
      false,
    );
    expect(subscriptionHostReady(links, { driver: "mistral", environmentId: "host-a" })).toBe(true);
    expect(subscriptionHostReady(links, { driver: "mistral", environmentId: "host-b" })).toBe(
      false,
    );
    expect(subscriptionHostReady(links, { driver: "mistral", environmentId: "host-c" })).toBe(
      false,
    );
    const unsigned = subscriptionAccountLinks([
      provider({
        environmentId: "host-b",
        driver: "mistral",
        auth: { status: "unauthenticated", type: "vibe_subscription" },
      }),
    ]);
    expect(unsigned).toHaveLength(1);
    expect(unsigned[0]).toMatchObject({
      kind: "account",
      restriction: "mistral-vibe",
      account: null,
      hosts: [expect.objectContaining({ status: "missing" })],
    });
  });
});

describe("Codex remote sign-in method", () => {
  it("starts device code only when the selected host advertises it", () => {
    expect(codexSignInMethodId(["chatgpt", "chatgpt-device-code"])).toBe("chatgpt-device-code");
    expect(codexSignInMethodId(["chatgpt"])).toBeUndefined();
  });
});

describe("Mistral Vibe sign-in", () => {
  it("starts Mistral AI Studio only when the selected host advertises it", () => {
    expect(mistralSignInMethodId(["browser-auth-delegated", "other"])).toBe(
      "browser-auth-delegated",
    );
    expect(mistralSignInMethodId(["chatgpt", "claude-host-login"])).toBeUndefined();
  });

  it("opens the Studio page outside the app and classifies the host result", () => {
    const studio = "https://studio.mistral.ai/account";
    expect(isLoopbackProviderAuthorization(studio)).toBe(false);
    expect(
      subscriptionSignInStep({
        driver: "mistral",
        phase: "waiting",
        message: "Complete sign-in to continue.",
        authorizationUrl: null,
        interaction: { type: "browser", url: studio },
      }),
    ).toEqual({ step: "browser", url: studio, capture: "external" });
    expect(providerSignInNavigation(studio, "http://127.0.0.1:9/callback")).toEqual({
      action: "block",
    });
    expect(
      subscriptionSignInStep({
        driver: "mistral",
        phase: "succeeded",
        message: "Sign-in complete.",
        authorizationUrl: null,
        interaction: null,
      }).step,
    ).toBe("succeeded");
    expect(
      subscriptionSignInStep({
        driver: "mistral",
        phase: "failed",
        message: "Sign-in expired. Start again.",
        authorizationUrl: null,
        interaction: null,
      }).step,
    ).toBe("expired");
    expect(
      subscriptionSignInStep({
        driver: "mistral",
        phase: "failed",
        message: "Sign-in cancelled.",
        authorizationUrl: null,
        interaction: null,
      }).step,
    ).toBe("cancelled");
    expect(
      subscriptionSignInStep({
        driver: "mistral",
        phase: "cancelled",
        message: "Sign-in cancelled.",
        authorizationUrl: null,
        interaction: null,
      }).step,
    ).toBe("cancelled");
    expect(
      subscriptionSignInStep({
        driver: "mistral",
        phase: "failed",
        message: "Mistral Vibe could not finish sign-in.",
        authorizationUrl: null,
        interaction: null,
      }).step,
    ).toBe("failed");
    expect(
      subscriptionSignInStep({
        driver: "mistral",
        phase: "waiting",
        message: null,
        authorizationUrl: null,
        interaction: { type: "credentials" },
      }).step,
    ).toBe("api-key");
  });
});

describe("Claude host sign-in", () => {
  it("starts the host CLI only when that host advertises it", () => {
    expect(claudeSignInMethodId(["claude-host-login"])).toBe("claude-host-login");
    expect(claudeSignInMethodId(["chatgpt"])).toBeUndefined();
  });

  it("accepts only a first-party https sign-in page", () => {
    expect(claudeBrowserSignInUrl("https://platform.claude.com/oauth/authorize?x=1")).toBe(
      "https://platform.claude.com/oauth/authorize?x=1",
    );
    expect(claudeBrowserSignInUrl("https://claude.ai/login")).toBe("https://claude.ai/login");
    expect(claudeBrowserSignInUrl("https://claude.com/cai/oauth/authorize")).toBe(
      "https://claude.com/cai/oauth/authorize",
    );
    expect(claudeBrowserSignInUrl("http://platform.claude.com/oauth/authorize")).toBeUndefined();
    expect(claudeBrowserSignInUrl("https://evil.com/oauth/authorize")).toBeUndefined();
    expect(claudeBrowserSignInUrl("https://platform.claude.com.evil.com/oauth")).toBeUndefined();
    expect(
      claudeBrowserSignInUrl("https://user:pass@platform.claude.com/oauth/authorize"),
    ).toBeUndefined();
    expect(claudeBrowserSignInUrl("javascript:alert(1)")).toBeUndefined();
  });
});

describe("provider sign-in on a phone", () => {
  const authorize = authorizationUrl();
  const callback = `${REDIRECT}?code=one-time-code&state=${STATE}`;

  it("returns the provider callback to the selected host and blocks anything else", () => {
    expect(providerSignInNavigation(authorize, "https://auth.openai.com/log-in")).toEqual({
      action: "allow",
    });
    expect(providerSignInNavigation(authorize, callback)).toEqual({
      action: "complete",
      callbackUrl: callback,
    });
    expect(
      providerSignInNavigation(authorize, `${REDIRECT}?code=one-time-code&state=${"x".repeat(32)}`),
    ).toEqual({ action: "block" });
    expect(providerSignInNavigation(authorize, "javascript:alert(1)")).toEqual({ action: "block" });
    expect(providerSignInNavigation(authorize, "http://127.0.0.1:54321/other")).toEqual({
      action: "block",
    });
    expect(JSON.stringify(providerSignInNavigation(authorize, callback))).not.toContain(
      "access_token",
    );
  });

  it("covers start, success, cancel, expiry, retry, and a shell page that is not sign-in", () => {
    expect(
      subscriptionSignInStep({
        driver: "codex",
        phase: "starting",
        message: "Starting sign-in.",
        authorizationUrl: null,
        interaction: null,
      }).step,
    ).toBe("starting");
    expect(
      subscriptionSignInStep({
        driver: "codex",
        phase: "waiting",
        message: "Complete sign-in to continue.",
        authorizationUrl: authorize,
        interaction: { type: "browser", url: authorize, acceptsCallback: true },
      }),
    ).toEqual({ step: "browser", url: authorize, capture: "loopback" });
    expect(
      subscriptionSignInStep({
        driver: "codex",
        phase: "verifying",
        message: "Checking provider sign-in.",
        authorizationUrl: null,
        interaction: null,
      }).step,
    ).toBe("verifying");
    expect(
      subscriptionSignInStep({
        driver: "codex",
        phase: "succeeded",
        message: "Sign-in complete.",
        authorizationUrl: null,
        interaction: null,
      }).step,
    ).toBe("succeeded");
    expect(
      subscriptionSignInStep({
        driver: "codex",
        phase: "cancelled",
        message: "Sign-in cancelled.",
        authorizationUrl: null,
        interaction: null,
      }).step,
    ).toBe("cancelled");
    expect(
      subscriptionSignInStep({
        driver: "codex",
        phase: "failed",
        message: "Sign-in expired. Start again.",
        authorizationUrl: null,
        interaction: null,
      }).step,
    ).toBe("expired");
    expect(
      subscriptionSignInStep({
        driver: "codex",
        phase: "failed",
        message: "ChatGPT sign-in could not be completed. Start again.",
        authorizationUrl: null,
        interaction: null,
      }).step,
    ).toBe("failed");
    expect(
      subscriptionSignInStep({
        driver: "codex",
        phase: "waiting",
        message: null,
        authorizationUrl: null,
        interaction: {
          type: "terminal",
          output: "\u001b[32mOpen a shell on P1 and paste this token.\u001b[0m",
        },
      }),
    ).toEqual({ step: "host-local", restriction: "codex-host-session" });
    expect(providerSignInUrl("\u001b[32mOpen a shell on P1 and paste this token.\u001b[0m")).toBe(
      undefined,
    );
    expect(
      subscriptionSignInStep({
        driver: "claudeAgent",
        phase: "idle",
        message: null,
        authorizationUrl: null,
        interaction: null,
      }),
    ).toEqual({ step: "host-local", restriction: "claude-host-login" });
    expect(
      subscriptionSignInStep({
        driver: "mistral",
        phase: "waiting",
        message: null,
        authorizationUrl: null,
        interaction: { type: "credentials" },
      }).step,
    ).toBe("api-key");
    const page = "https://auth.example.test/device";
    expect(providerSignInUrl(`continue at ${page}.`)).toBe(page);
    expect(
      subscriptionSignInStep({
        driver: "codex",
        phase: "waiting",
        message: null,
        authorizationUrl: null,
        interaction: { type: "terminal", output: `continue at ${page}` },
      }),
    ).toEqual({ step: "browser", url: page, capture: "external" });
  });
});
