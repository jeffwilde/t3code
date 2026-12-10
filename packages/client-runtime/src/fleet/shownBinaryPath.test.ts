import { describe, expect, it } from "vite-plus/test";

import { hasAbsoluteBinaryPath, shownBinaryPath, shownInstallTitle } from "./shownBinaryPath.ts";

const storeBinary = "/nix/store/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-pi-1.7.0/bin/pi";

describe("a host row's binary", () => {
  it("never names a Nix store path", () => {
    expect(shownBinaryPath(storeBinary)).toBeNull();
    expect(shownBinaryPath("/nix/store")).toBeNull();
    expect(shownBinaryPath("/nix/store-backup/bin/pi")).toBe("/nix/store-backup/bin/pi");
  });

  it("keeps a path the user picked and omits the fleet command", () => {
    expect(shownBinaryPath("/opt/tools/pi")).toBe("/opt/tools/pi");
    expect(shownBinaryPath("pi")).toBeNull();
    expect(shownBinaryPath(undefined)).toBeNull();
    expect(hasAbsoluteBinaryPath(storeBinary)).toBe(true);
    expect(hasAbsoluteBinaryPath("pi")).toBe(false);
  });

  it("does not put a store path in another install's title", () => {
    expect(shownInstallTitle(storeBinary, "1.7.0", "Another install")).toBe("1.7.0");
    expect(shownInstallTitle(storeBinary, null, "Another install")).toBe("Another install");
    expect(shownInstallTitle("/opt/tools/pi", "1.7.0", "Another install")).toBe(
      "/opt/tools/pi 1.7.0",
    );
    expect(shownInstallTitle("/opt/tools/pi", null, "Another install")).toBe("/opt/tools/pi");
  });
});
