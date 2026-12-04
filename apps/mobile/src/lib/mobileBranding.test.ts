import { describe, expect, it } from "vite-plus/test";

import { resolveMobileBrandTitle } from "./mobileBranding";

describe("resolveMobileBrandTitle", () => {
  it("shows the T3 mark, Code and the Beta badge in a vendor build", () => {
    expect(resolveMobileBrandTitle("production", false)).toEqual({
      wordmark: true,
      text: "Code",
      stage: "Beta",
    });
  });

  it("says RoboCode, without the T3 mark or T3's Beta badge, in a fleet build", () => {
    expect(resolveMobileBrandTitle("production", true)).toEqual({
      wordmark: false,
      text: "RoboCode",
      stage: null,
    });
    expect(resolveMobileBrandTitle("development", true).stage).toBe("Dev");
  });
});
