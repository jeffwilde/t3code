import {
  ProviderInstanceId,
  type ProviderAuthMethod,
  type ProviderAuthState,
} from "@t3tools/contracts";
import { describe, expect, it } from "@effect/vitest";

import {
  codeResponse,
  defaultSignInMethod,
  loopbackCallbackFromNavigation,
  providerSignInNavigation,
  providerSignInUrl,
  signInStep,
  usableSignInMethods,
} from "./index.ts";

const NOW = Date.parse("2026-12-03T12:00:00.000Z");
const WEB = { captureLoopback: false };
const DESKTOP = { captureLoopback: true };

const method = (id: string, fields: Partial<ProviderAuthMethod> = {}): ProviderAuthMethod => ({
  id,
  name: id,
  description: null,
  type: "agent",
  ...fields,
});

const waiting = (fields: Partial<ProviderAuthState>): ProviderAuthState => ({
  instanceId: ProviderInstanceId.make("any"),
  phase: "waiting",
  flowId: "flow-1",
  authorizationUrl: null,
  expiresAt: null,
  message: null,
  interaction: null,
  ...fields,
});

const LOOPBACK =
  "https://id.example/authorize?redirect_uri=http%3A%2F%2F127.0.0.1%3A1455%2Fcb&state=abcdefgh12345678";

describe("method choice", () => {
  it("hides host-only methods and requirements the platform cannot meet, failing closed", () => {
    const methods = [
      method("a", { remoteCapable: false }),
      method("b", { requires: ["loopbackCapture"] }),
      method("c", { requires: ["somethingNew" as "loopbackCapture"] }),
      method("d"),
    ];
    expect(usableSignInMethods(methods, WEB).map((m) => m.id)).toEqual(["d"]);
    expect(usableSignInMethods(methods, DESKTOP).map((m) => m.id)).toEqual(["b", "d"]);
  });

  it("starts the preferred usable method, else the first; an unmarked host chooses itself", () => {
    expect(defaultSignInMethod(undefined, WEB)).toEqual({ kind: "host-default" });
    expect(defaultSignInMethod([method("x"), method("y")], WEB)).toEqual({ kind: "host-default" });
    const marked = [method("x", { remoteCapable: true }), method("y", { preferred: true })];
    expect(defaultSignInMethod(marked, WEB)).toEqual({ kind: "method", method: marked[1] });
    const onlyLoopback = [method("z", { requires: ["loopbackCapture"], preferred: true })];
    expect(defaultSignInMethod(onlyLoopback, WEB)).toEqual({ kind: "none" });
    expect(defaultSignInMethod([], WEB)).toEqual({ kind: "none" });
  });
});

describe("signInStep", () => {
  it("names how a browser step's callback comes back", () => {
    const page = (acceptsCallback: boolean | undefined, url = LOOPBACK) =>
      waiting({
        interaction: {
          type: "browser",
          id: "b",
          url,
          requiresConsent: false,
          ...(acceptsCallback === undefined ? {} : { acceptsCallback }),
        },
      });
    expect(signInStep(page(undefined), DESKTOP, NOW)).toMatchObject({ callback: "none" });
    expect(signInStep(page(true), DESKTOP, NOW)).toMatchObject({ callback: "loopback" });
    expect(signInStep(page(true), WEB, NOW)).toMatchObject({ callback: "paste" });
    expect(signInStep(page(true, "https://id.example/x"), DESKTOP, NOW)).toMatchObject({
      callback: "paste",
    });
  });

  it("turns an older host's terminal prompt into its page and a code field", () => {
    const state = waiting({
      interaction: {
        type: "terminal",
        id: "t",
        output: "\u001b[1mOpen https://login.example/a?x=1 and paste the code.\u001b[0m\r\n",
      },
    });
    expect(signInStep(state, WEB, NOW)).toEqual({
      step: "code",
      interactionId: "t",
      url: "https://login.example/a?x=1",
      label: null,
      format: null,
    });
    expect(codeResponse(state.interaction!, " 42 ")).toEqual({ type: "terminal", data: "42\r" });
    expect(codeResponse({ type: "code", id: "c", label: "Code" }, " 42 ")).toEqual({
      type: "code",
      value: "42",
    });
  });

  it("reads expiry from the host's deadline, not its message", () => {
    const expiresAt = "2026-12-03T11:59:59.000Z";
    expect(signInStep(waiting({ expiresAt }), WEB, NOW)).toEqual({ step: "expired" });
    expect(signInStep(waiting({ phase: "failed", expiresAt, message: "x" }), WEB, NOW)).toEqual({
      step: "expired",
    });
    expect(signInStep(waiting({ phase: "failed", message: "Nope." }), WEB, NOW)).toEqual({
      step: "failed",
      message: "Nope.",
    });
    expect(signInStep(waiting({}), WEB, NOW)).toEqual({ step: "verifying" });
    expect(signInStep(undefined, WEB, NOW)).toEqual({ step: "idle" });
  });
});

describe("sign-in navigation", () => {
  it("hands back only the redirect that answers this sign-in", () => {
    const answer = "http://127.0.0.1:1455/cb?code=c1&state=abcdefgh12345678";
    expect(providerSignInNavigation(LOOPBACK, answer)).toEqual({
      action: "complete",
      callbackUrl: answer,
    });
    expect(
      loopbackCallbackFromNavigation(LOOPBACK, "http://127.0.0.1:1455/cb?code=c1&state=other12345"),
    ).toBeUndefined();
    expect(providerSignInNavigation(LOOPBACK, "https://id.example/consent")).toEqual({
      action: "allow",
    });
    expect(providerSignInNavigation(LOOPBACK, "http://evil.example/")).toEqual({ action: "block" });
    expect(providerSignInNavigation(LOOPBACK, "https://u:p@id.example/")).toEqual({
      action: "block",
    });
  });

  it("finds one sign-in page in prompt output and refuses to guess between several", () => {
    expect(providerSignInUrl("go to https://a.example/x.")).toBe("https://a.example/x");
    expect(providerSignInUrl("https://a.example/x or https://b.example/y")).toBeUndefined();
    expect(providerSignInUrl("no page here")).toBeUndefined();
  });
});
