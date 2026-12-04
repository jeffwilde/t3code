import { describe, expect, it } from "@effect/vitest";

import {
  VIBE_CANCEL_STOP_REASON,
  VIBE_DELEGATED_AUTH_METHOD,
  VIBE_SIGN_IN_CANCELLED,
  VIBE_SIGN_IN_EXPIRED,
  VIBE_SIGN_IN_FAILED,
  classifyVibeAuthError,
  classifyVibeCredential,
  delegatedAuthCompleteParams,
  delegatedAuthStartParams,
  isTransientVibeStatusError,
  parseDelegatedAuthComplete,
  parseDelegatedAuthStart,
  parseVibeAuthStatus,
  vibeAuthMethodsAdvertised,
  vibeRuntimeEnvironment,
} from "./vibeAuthContract.ts";

const START = {
  _meta: {
    "browser-auth-delegated": {
      attemptId: "attempt-1",
      expiresAt: "2026-12-03T18:00:00Z",
      signInUrl: "https://console.mistral.ai/vibe/sign-in?attempt=attempt-1",
    },
  },
};

describe("Mistral Vibe sign-in contract", () => {
  it("keeps a direct API key out of the Vibe process", () => {
    expect(
      vibeRuntimeEnvironment({
        PATH: "/usr/bin",
        MISTRAL_API_KEY: "direct-api-credential",
        VIBE_HOME: "/tmp/vibe-home",
      }),
    ).toEqual({ PATH: "/usr/bin", VIBE_HOME: "/tmp/vibe-home" });
  });

  it("starts the vendor delegated browser sign-in", () => {
    expect(delegatedAuthStartParams()).toEqual({
      methodId: VIBE_DELEGATED_AUTH_METHOD,
      _meta: { action: "start", signInTarget: "mistral" },
    });
    expect(parseDelegatedAuthStart(START)).toEqual({
      state: "started",
      attemptId: "attempt-1",
      expiresAt: "2026-12-03T18:00:00.000Z",
      signInUrl: "https://console.mistral.ai/vibe/sign-in?attempt=attempt-1",
    });
    expect(delegatedAuthCompleteParams("attempt-1")._meta).toEqual({
      action: "complete",
      attemptId: "attempt-1",
    });
  });

  it("names success, expiry, and cancel from the vendor messages", () => {
    expect(
      parseDelegatedAuthComplete({
        _meta: { "browser-auth-delegated": { attemptId: "attempt-1", status: "completed" } },
      }),
    ).toEqual({ state: "succeeded" });
    expect(classifyVibeAuthError("Browser sign-in expired.")).toEqual({
      state: "expired",
      detail: VIBE_SIGN_IN_EXPIRED,
    });
    expect(classifyVibeAuthError("Browser sign-in timed out.")).toEqual({
      state: "expired",
      detail: VIBE_SIGN_IN_EXPIRED,
    });
    expect(classifyVibeAuthError("Browser sign-in was denied.")).toEqual({
      state: "cancelled",
      detail: VIBE_SIGN_IN_CANCELLED,
    });
    expect(classifyVibeAuthError("")).toEqual({ state: "failed", detail: VIBE_SIGN_IN_FAILED });
    expect(VIBE_CANCEL_STOP_REASON).toBe("cancelled");
  });

  it("rejects a sign-in URL that is not an http page and hides credential-shaped errors", () => {
    expect(
      parseDelegatedAuthStart({
        _meta: {
          "browser-auth-delegated": {
            attemptId: "attempt-1",
            expiresAt: "2026-12-03T18:00:00Z",
            signInUrl: "javascript:alert(1)",
          },
        },
      }),
    ).toEqual({ state: "failed", detail: VIBE_SIGN_IN_FAILED });
    expect(classifyVibeAuthError("Bearer sk-live-secret")).toEqual({
      state: "failed",
      detail: VIBE_SIGN_IN_FAILED,
    });
  });

  it("keeps the subscription credential distinct from a process API key", () => {
    const subscription = parseVibeAuthStatus({
      authenticated: true,
      authState: "os_keyring",
      signOutAvailable: true,
      customDomain: null,
      customDomainLocked: false,
      configError: null,
    });
    expect(subscription && classifyVibeCredential(subscription)).toEqual({
      kind: "subscription",
      store: "os_keyring",
      signOutAvailable: true,
    });
    const file = parseVibeAuthStatus({
      authenticated: true,
      authState: "vibe_home_env_file",
      signOutAvailable: true,
    });
    expect(file && classifyVibeCredential(file).kind).toBe("subscription");
    const apiKey = parseVibeAuthStatus({
      authenticated: true,
      authState: "process_env",
      signOutAvailable: false,
    });
    expect(apiKey && classifyVibeCredential(apiKey)).toEqual({ kind: "process_api_key" });
    const signedOut = parseVibeAuthStatus({
      authenticated: false,
      authState: "signed_out",
      signOutAvailable: false,
    });
    expect(signedOut && classifyVibeCredential(signedOut)).toEqual({ kind: "signed_out" });
  });

  it("requires the delegated method before a client can open the browser", () => {
    expect(
      vibeAuthMethodsAdvertised({
        result: {
          authMethods: [{ id: "browser-auth" }, { id: VIBE_DELEGATED_AUTH_METHOD }],
        },
      }),
    ).toBe(true);
    expect(vibeAuthMethodsAdvertised({ result: { authMethods: [{ id: "browser-auth" }] } })).toBe(
      false,
    );
  });
});

describe("isTransientVibeStatusError", () => {
  it("asks again after one failed status poll, and stops on anything final", () => {
    expect(isTransientVibeStatusError("Browser sign-in status could not be retrieved.")).toBe(true);
    expect(isTransientVibeStatusError(VIBE_SIGN_IN_EXPIRED)).toBe(false);
    expect(isTransientVibeStatusError(VIBE_SIGN_IN_CANCELLED)).toBe(false);
    expect(isTransientVibeStatusError(VIBE_SIGN_IN_FAILED)).toBe(false);
  });
});
