import { describe, expect, it } from "vite-plus/test";

import { readableVersion } from "./readableVersion";

describe("readableVersion", () => {
  it("reads a nightly build id as its version, channel and day", () => {
    expect(readableVersion("0.1.14-nightly.20261203.5637+fleet.0f68ccd15e", "en")).toBe(
      "0.1.14 nightly, Dec 3",
    );
  });

  it("drops build metadata from any other version", () => {
    expect(readableVersion("0.1.14+fleet.0f68ccd15e", "en")).toBe("0.1.14");
    expect(readableVersion("1.2.3", "en")).toBe("1.2.3");
  });
});
