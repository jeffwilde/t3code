import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

const mocks = vi.hoisted(() => ({
  os: "android" as "android" | "ios",
  module: null as null | Record<string, (...args: unknown[]) => unknown>,
}));

vi.mock("react-native", () => ({
  Platform: {
    get OS() {
      return mocks.os;
    },
  },
}));
vi.mock("expo", () => ({
  requireOptionalNativeModule: (name: string) => (name === "T3InstallSource" ? mocks.module : null),
}));

import type { RepairDescriptor } from "@t3tools/contracts";

import {
  androidClientInstallation,
  clientUpgradeAvailable,
  installerTakesUpdates,
  openInstallerUpdate,
  readAndroidInstallEvidence,
  readBundledClientBootstrap,
  readClientBootstrap,
  type AndroidInstallEvidence,
} from "./clientInstallation";

const storeInstall: AndroidInstallEvidence = {
  packageName: "com.example.app",
  versionName: "1.2.3",
  versionCode: 1203,
  installingPackageName: "com.example.store",
  initiatingPackageName: "com.example.store",
};

beforeEach(() => {
  mocks.os = "android";
  mocks.module = {
    evidence: () => storeInstall,
    bootstrap: () => '{"schemaVersion":1}',
    openInstallerUpdate: () => true,
  };
});

describe("client installation evidence", () => {
  it("reads the installer that the package manager recorded", () => {
    expect(readAndroidInstallEvidence()).toEqual(storeInstall);
  });

  it("reports nothing off Android or without the native module", () => {
    mocks.os = "ios";
    expect(readAndroidInstallEvidence()).toBeNull();
    expect(readBundledClientBootstrap()).toBeNull();
    expect(openInstallerUpdate()).toBe(false);
    mocks.os = "android";
    mocks.module = null;
    expect(readAndroidInstallEvidence()).toBeNull();
    expect(openInstallerUpdate()).toBe(false);
  });

  it("treats a native failure as no evidence and no hand-off", () => {
    mocks.module = {
      evidence: () => {
        throw new Error("not active");
      },
      bootstrap: () => {
        throw new Error("not active");
      },
      openInstallerUpdate: () => {
        throw new Error("not active");
      },
    };
    expect(readAndroidInstallEvidence()).toBeNull();
    expect(readBundledClientBootstrap()).toBeNull();
    expect(openInstallerUpdate()).toBe(false);
  });

  it("returns the bundled bootstrap text unchanged", () => {
    expect(readBundledClientBootstrap()).toBe('{"schemaVersion":1}');
  });

  it("asks only a store-like installer for updates", () => {
    expect(installerTakesUpdates(storeInstall)).toBe(true);
    expect(installerTakesUpdates(null)).toBe(false);
    expect(installerTakesUpdates({ ...storeInstall, installingPackageName: null })).toBe(false);
    for (const installer of [
      "com.android.packageinstaller",
      "com.google.android.packageinstaller",
      "com.android.shell",
      storeInstall.packageName,
    ]) {
      expect(installerTakesUpdates({ ...storeInstall, installingPackageName: installer })).toBe(
        false,
      );
    }
  });

  it("decodes the bundled bootstrap and ignores one that does not decode", () => {
    mocks.module!.bootstrap = () =>
      '{"schemaVersion":1,"ownerIdentity":{"kind":"example-identity"}}';
    expect(readClientBootstrap()).toEqual({
      schemaVersion: 1,
      ownerIdentity: { kind: "example-identity" },
    });
    mocks.module!.bootstrap = () => '{"schemaVersion":2}';
    expect(readClientBootstrap()).toBeNull();
    mocks.module!.bootstrap = () => "not json";
    expect(readClientBootstrap()).toBeNull();
    mocks.module!.bootstrap = () => null;
    expect(readClientBootstrap()).toBeNull();
  });

  it("describes the install as a read-only client its installer updates", () => {
    expect(androidClientInstallation(storeInstall)).toEqual({
      platform: "android",
      appVersion: "1.2.3",
      installerPackage: "com.example.store",
      readOnly: true,
      selfUpdatable: false,
    });
    expect(
      androidClientInstallation({
        ...storeInstall,
        versionName: null,
        installingPackageName: null,
      }),
    ).toEqual({ platform: "android", readOnly: true, selfUpdatable: false });
  });

  it("offers the upgrade hand-off only for this client's version repair", () => {
    const repair: RepairDescriptor = {
      kind: "client.version",
      subject: { client: androidClientInstallation(storeInstall) },
      facts: { installed: "1.2.3", declared: "1.3.0" },
      actions: ["update-client"],
    };
    expect(clientUpgradeAvailable(repair, storeInstall)).toBe(true);
    expect(clientUpgradeAvailable({ ...repair, actions: ["fix-with-agent"] }, storeInstall)).toBe(
      false,
    );
    expect(clientUpgradeAvailable({ ...repair, kind: "server.version" }, storeInstall)).toBe(false);
    expect(
      clientUpgradeAvailable(
        { ...repair, subject: { client: { ...repair.subject.client!, platform: "desktop" } } },
        storeInstall,
      ),
    ).toBe(false);
    expect(
      clientUpgradeAvailable(repair, {
        ...storeInstall,
        installingPackageName: "com.android.shell",
      }),
    ).toBe(false);
  });
});
