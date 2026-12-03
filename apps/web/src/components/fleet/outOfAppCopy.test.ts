import { describe, expect, it } from "vite-plus/test";

import { pairingCodeHint, triageFailureDetail, updateCommandCopiedDetail } from "./outOfAppCopy";

const OUT_OF_APP = /npx|t3 pair|in a terminal/i;

describe("out-of-app copy", () => {
  it("is unreachable in a fleet build", () => {
    expect(pairingCodeHint(true)).not.toMatch(OUT_OF_APP);
    expect(updateCommandCopiedDetail(true)).toBeUndefined();
    expect(triageFailureDetail("The host did not answer.", "npx t3 triage", true)).toBe(
      "The host did not answer.",
    );
  });

  it("keeps the vendor build's text", () => {
    expect(pairingCodeHint(false)).toBe("From Sharing & access there, or t3 pair");
    expect(updateCommandCopiedDetail(false)).toBe(
      "Run it in a terminal when you are ready to update.",
    );
    expect(triageFailureDetail("The host did not answer.", "npx t3 triage", false)).toBe(
      "The host did not answer. Run npx t3 triage in a terminal on that machine instead.",
    );
  });
});
