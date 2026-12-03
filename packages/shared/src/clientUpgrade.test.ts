import { describe, expect, it } from "vite-plus/test";

import {
  decideClientUpgrade,
  readClientReleaseBackend,
  type RunningBackend,
} from "./clientUpgrade.ts";

const nixServer: RunningBackend = {
  serverVersion: "0.1.12",
  orchestrationProtocol: 4,
  replacedWithApp: false,
};

const localServer: RunningBackend = {
  serverVersion: "0.1.11",
  orchestrationProtocol: 4,
  replacedWithApp: true,
};

describe("decideClientUpgrade", () => {
  it("installs an idle automatic window and waits while the window is in use", () => {
    expect(
      decideClientUpgrade({
        behavior: "automatic",
        userRequested: false,
        window: "idle",
        runningBackends: [nixServer],
        constraint: null,
      }).action,
    ).toBe("upgrade");
    expect(
      decideClientUpgrade({
        behavior: "automatic",
        userRequested: false,
        window: "active",
        runningBackends: [nixServer],
        constraint: null,
      }),
    ).toEqual({ action: "notify", reason: "active" });
  });

  it("lets a click install while the window is in use, and waits for delayed or manual", () => {
    expect(
      decideClientUpgrade({
        behavior: "automatic",
        userRequested: true,
        window: "active",
        runningBackends: [nixServer],
        constraint: null,
      }).action,
    ).toBe("upgrade");
    expect(
      decideClientUpgrade({
        behavior: "delayed",
        userRequested: false,
        window: "idle",
        runningBackends: [],
        constraint: null,
      }),
    ).toEqual({ action: "notify", reason: "delayed" });
    expect(
      decideClientUpgrade({
        behavior: "manual",
        userRequested: false,
        window: "idle",
        runningBackends: [],
        constraint: null,
      }),
    ).toEqual({ action: "notify", reason: "manual" });
  });

  it("holds a client that would break a session server the upgrade leaves running", () => {
    const constraint = {
      minServerVersion: "0.1.12",
      brokenServerVersions: ["0.1.12"],
      orchestrationProtocol: 5,
    };
    expect(
      decideClientUpgrade({
        behavior: "automatic",
        userRequested: true,
        window: "idle",
        runningBackends: [localServer, nixServer],
        constraint,
      }),
    ).toEqual({ action: "hold", reason: "backend", serverVersion: "0.1.12" });
    expect(
      decideClientUpgrade({
        behavior: "automatic",
        userRequested: true,
        window: "idle",
        runningBackends: null,
        constraint,
      }),
    ).toEqual({ action: "hold", reason: "backend", serverVersion: "unknown" });
  });

  it("ignores the app's own server and an announcement that names no break", () => {
    expect(
      decideClientUpgrade({
        behavior: "automatic",
        userRequested: false,
        window: "idle",
        runningBackends: [localServer],
        constraint: { minServerVersion: "0.1.12" },
      }).action,
    ).toBe("upgrade");
    expect(readClientReleaseBackend({ version: "0.1.12", backend: {} })).toBeNull();
    expect(
      readClientReleaseBackend({
        backend: { minServerVersion: "0.1.12", brokenServerVersions: ["0.1.11"] },
      }),
    ).toEqual({
      minServerVersion: "0.1.12",
      brokenServerVersions: ["0.1.11"],
    });
  });
});
