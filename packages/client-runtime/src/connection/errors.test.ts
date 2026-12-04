import { describe, expect, it } from "vite-plus/test";

import { credentialMissingError, profileMissingError } from "./errors.ts";

describe("connection errors people read", () => {
  it("name the host, never an internal profile id", () => {
    // rc11 (2.8.8): the header read "Connection profile bearer:1ecba… is unavailable".
    const profile = profileMissingError("apex");
    const credential = credentialMissingError("apex");
    for (const error of [profile, credential, profileMissingError(), credentialMissingError()]) {
      expect(error.detail).not.toMatch(/bearer:|ssh:|profile [a-z]+:/i);
    }
    expect(profile.detail).toBe("The saved connection to apex is incomplete. Add the host again.");
    expect(credential.detail).toBe("The saved sign-in for apex is missing. Add the host again.");
  });
});
