import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as TestClock from "effect/testing/TestClock";

import {
  VIBE_CANCEL_STOP_REASON,
  VIBE_DELEGATED_AUTH_METHOD,
  VIBE_SIGN_IN_CANCELLED,
  VIBE_SIGN_IN_EXPIRED,
  VIBE_SIGN_IN_FAILED,
  VIBE_SIGN_IN_RATE_LIMITED,
  classifyVibeAuthError,
  classifyVibeCredential,
  delegatedAuthCompleteParams,
  delegatedAuthStartParams,
  isTransientVibeStatusError,
  isVibeExchangeFailure,
  parseDelegatedAuthComplete,
  parseDelegatedAuthStart,
  parseVibeAuthStatus,
  vibeAuthMethodsAdvertised,
  vibeLogShowsRateLimit,
  vibeRuntimeEnvironment,
} from "./vibeAuthContract.ts";
import { VIBE_SIGN_IN_RETRY } from "./vibeSignIn.ts";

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

describe("Mistral rate limits", () => {
  it("names a 429 as Mistral limiting sign-in, and keeps the attempt going", () => {
    for (const message of [
      "Too many requests. Retry later.",
      "status_code=429",
      "Rate limit exceeded",
    ]) {
      expect(classifyVibeAuthError(message)).toEqual({
        state: "failed",
        detail: VIBE_SIGN_IN_RATE_LIMITED,
      });
    }
    expect(isTransientVibeStatusError(VIBE_SIGN_IN_RATE_LIMITED)).toBe(true);
    expect(VIBE_SIGN_IN_RATE_LIMITED).toBe(
      "Mistral is limiting sign-in requests right now. Try again in a few minutes.",
    );
  });

  it("finds the 429 Vibe logs but leaves out of its exchange error", () => {
    expect(isVibeExchangeFailure("Failed to exchange browser sign-in for an API key")).toBe(true);
    const log = [
      "2026-12-04 13:01:58 INFO Browser sign-in completed",
      "2026-12-04 13:02:01 WARNING Browser sign-in exchange request returned status_code=429 for api_base_url=https://console.mistral.ai/api response_detail=Too many requests. Retry later.",
    ].join("\n");
    expect(vibeLogShowsRateLimit(log)).toBe(true);
    expect(
      vibeLogShowsRateLimit("2026-12-04 13:02:01 ERROR exchange returned status_code=500"),
    ).toBe(false);
  });

  it.effect("polls a sign-in a few times over ten minutes, not every two seconds", () =>
    Effect.gen(function* () {
      let polls = 0;
      const fiber = yield* Effect.sync(() => {
        polls += 1;
      }).pipe(
        Effect.andThen(Effect.fail("status could not be retrieved")),
        Effect.retry({ schedule: VIBE_SIGN_IN_RETRY }),
        Effect.forkChild,
      );
      yield* TestClock.adjust("10 minutes");
      yield* Fiber.interrupt(fiber);
      // 5s, 10s, 20s, 40s, then once a minute: 14 polls, where the old 2s spacing made 300.
      expect(polls).toBeLessThanOrEqual(15);
      expect(polls).toBeGreaterThanOrEqual(10);
    }),
  );
});
