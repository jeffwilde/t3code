import { useProviderSignIn as providerSignIn, type FleetRpc } from "@t3tools/client-runtime/fleet";
import {
  EnvironmentId,
  ProviderInstanceId,
  type ProviderAuthMethod,
  type ProviderAuthState,
} from "@t3tools/contracts";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { vi } from "vite-plus/test";

import { makeDesktopFleetPlatform } from "./fleetClient";
import { availableSignInMethods, signInStep } from "./fleetSignIn.logic";

const host = EnvironmentId.make("host-a");
const codex = ProviderInstanceId.make("codex");
const loopbackPage =
  "https://auth.example/oauth/authorize?state=s1&redirect_uri=http%3A%2F%2Flocalhost%3A1455%2Fauth%2Fcallback";

const waiting = (url: string): ProviderAuthState => ({
  instanceId: codex,
  phase: "waiting",
  flowId: "flow-1",
  authorizationUrl: url,
  expiresAt: null,
  message: null,
  interaction: { type: "browser", id: "page", url, requiresConsent: false, acceptsCallback: true },
});

/** A host whose sign-in redirects to the device that opened the page, as Codex's managed one does. */
const loopbackHost = () => {
  let state = waiting(loopbackPage);
  const complete = vi.fn((_input: { readonly callbackUrl: string }) => {
    state = { ...state, phase: "succeeded", interaction: null };
    return Effect.succeed(state);
  });
  const rpc = {
    providerAuth: {
      state: () => Stream.suspend(() => Stream.succeed(state)),
      start: (_host: EnvironmentId, input: { readonly callbackMode?: string }) =>
        input.callbackMode === "client"
          ? Effect.succeed(state)
          : Effect.die("a desktop with a loopback listener asks for the client callback"),
      complete: (_host: EnvironmentId, input: { readonly callbackUrl: string }) => complete(input),
    },
  } as unknown as FleetRpc;
  return { rpc, complete };
};

describe("desktop sign-in", () => {
  it.effect(
    "opens a page that redirects to this machine once, and hands the host its callback",
    () =>
      Effect.gen(function* () {
        const callback = "http://localhost:1455/auth/callback?code=abc&state=s1";
        const receive = vi.fn((_url: string) => Promise.resolve(callback));
        const openExternal = vi.fn((_url: string) => Promise.resolve(true));
        const platform = makeDesktopFleetPlatform({
          receiveProviderAuthCallback: receive,
          openExternal,
        });
        const { rpc, complete } = loopbackHost();
        const signIn = providerSignIn(rpc, platform, host, codex);

        const started = yield* signIn.start();
        expect(signInStep(started, platform)).toMatchObject({
          kind: "interaction",
          capture: true,
          pasteCallback: false,
        });
        const done = yield* platform.captureLoopback!(loopbackPage).pipe(
          Effect.flatMap(signIn.complete),
        );

        expect(done.phase).toBe("succeeded");
        expect(receive).toHaveBeenCalledTimes(1);
        expect(openExternal).not.toHaveBeenCalled();
        expect(complete).toHaveBeenCalledWith(expect.objectContaining({ callbackUrl: callback }));
      }),
  );

  it.effect("opens any other page in the system browser", () =>
    Effect.gen(function* () {
      const receive = vi.fn((_url: string) => Promise.resolve(""));
      const openExternal = vi.fn((_url: string) => Promise.resolve(true));
      const platform = makeDesktopFleetPlatform({
        receiveProviderAuthCallback: receive,
        openExternal,
      });
      yield* platform.openUrl("https://provider.example/device");
      expect(openExternal).toHaveBeenCalledWith("https://provider.example/device");
      expect(receive).not.toHaveBeenCalled();
    }),
  );
});

describe("sign-in methods", () => {
  const method = (id: string, extra: Partial<ProviderAuthMethod> = {}): ProviderAuthMethod => ({
    id,
    name: id,
    description: null,
    type: "agent",
    ...extra,
  });

  it("offers the preferred method first and hides ones this device cannot finish", () => {
    const methods = [
      method("device-code"),
      method("browser-loopback", { requires: ["loopbackCapture"] }),
      method("setup-token", { preferred: true }),
    ];
    expect(availableSignInMethods(methods, {}).map((entry) => entry.id)).toEqual([
      "setup-token",
      "device-code",
    ]);
    expect(
      availableSignInMethods(methods, { captureLoopback: () => Effect.succeed("") }).map(
        (entry) => entry.id,
      ),
    ).toEqual(["setup-token", "device-code", "browser-loopback"]);
  });

  it("asks a browser without a listener to paste the address the page ends on", () => {
    expect(signInStep(waiting(loopbackPage), {})).toMatchObject({
      kind: "interaction",
      capture: false,
      pasteCallback: true,
    });
  });
});
