import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

const mocks = vi.hoisted(() => ({
  os: "android" as "android" | "ios",
  module: null as null | Record<string, ReturnType<typeof vi.fn>>,
}));

vi.mock("react-native", () => ({
  Platform: {
    get OS() {
      return mocks.os;
    },
  },
}));
vi.mock("expo", () => ({
  requireOptionalNativeModule: (name: string) =>
    name === "T3NativeControls" ? mocks.module : null,
}));

import {
  refreshRoboAccount,
  roboAccessToken,
  roboAccountState,
  signInToRobo,
  signOutOfRobo,
} from "./roboAccount";

const config = { issuer: "https://id.example", clientId: "app", audience: "https://t3.example" };

function nativeModule(signedIn: boolean, token = "access-token-0123456789abcdef") {
  return {
    roboAvailable: vi.fn(() => true),
    roboSignedIn: vi.fn(async () => signedIn),
    roboAccountName: vi.fn(async () => (signedIn ? "owner@example" : null)),
    roboAccessToken: vi.fn(async () => token),
    roboSignIn: vi.fn(async () => undefined),
    roboSignOut: vi.fn(async () => undefined),
  };
}

beforeEach(() => {
  mocks.os = "android";
  mocks.module = null;
});

describe("roboAccount", () => {
  it("asks the authenticator about the installation's audience", async () => {
    const native = nativeModule(true);
    mocks.module = native;
    expect(await refreshRoboAccount(config)).toEqual({ phase: "signed-in", name: "owner@example" });
    expect(native.roboSignedIn).toHaveBeenCalledWith(
      "https://id.example",
      "app",
      "https://t3.example",
    );
    expect(await roboAccessToken(config)).toBe("access-token-0123456789abcdef");
    expect(native.roboAccessToken).toHaveBeenCalledWith(
      "https://id.example",
      "app",
      "https://t3.example",
    );
  });

  it("is unavailable off Android and in a build without the Robo client", async () => {
    mocks.os = "ios";
    mocks.module = nativeModule(true);
    expect((await refreshRoboAccount(config)).phase).toBe("unavailable");
    mocks.os = "android";
    mocks.module = { ...nativeModule(true), roboAvailable: vi.fn(() => false) };
    expect((await refreshRoboAccount(config)).phase).toBe("unavailable");
    expect(await roboAccessToken(config)).toBeNull();
    await expect(signInToRobo(config)).rejects.toThrow("not available");
  });

  it("does not hand out a token that cannot be a bearer", async () => {
    mocks.module = nativeModule(true, "short");
    expect(await roboAccessToken(config)).toBeNull();
    mocks.module = {
      ...nativeModule(true),
      roboAccessToken: vi.fn(async () => Promise.reject(new Error("no account"))),
    };
    expect(await roboAccessToken(config)).toBeNull();
  });

  it("publishes the account after sign-in and sign-out", async () => {
    const native = nativeModule(true);
    mocks.module = native;
    await signInToRobo(config);
    expect(native.roboSignIn).toHaveBeenCalledWith(
      "https://id.example",
      "app",
      "https://t3.example",
    );
    expect(roboAccountState().phase).toBe("signed-in");
    native.roboSignedIn.mockResolvedValue(false);
    await signOutOfRobo(config);
    expect(native.roboSignOut).toHaveBeenCalledWith(
      "https://id.example",
      "app",
      "https://t3.example",
    );
    expect(roboAccountState()).toEqual({ phase: "signed-out", name: null });
  });

  it("hands the web login the bootstrap's issuer and client, and keeps the reason a sign-in failed", async () => {
    const native = {
      ...nativeModule(false),
      roboSignIn: vi.fn(async () => {
        throw new Error("Sign-in was cancelled.");
      }),
    };
    mocks.module = native;
    await expect(signInToRobo(config)).rejects.toThrow("Sign-in was cancelled.");
    expect(native.roboSignIn).toHaveBeenCalledWith(
      "https://id.example",
      "app",
      "https://t3.example",
    );
    expect(roboAccountState().phase).toBe("signed-out");
  });
});
