import type { ChangePolicy } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { effectiveMode, POLICY_KINDS, samePolicy, withKindMode } from "./changePolicy.logic";

const starting: ChangePolicy = {
  push: "pull-request",
  deploy: "ask",
  perKind: { "provider.version": { push: "merge", deploy: "automatic" } },
};

describe("change policy", () => {
  it("never lets the policy govern credentials, sign-ins or itself", () => {
    expect(POLICY_KINDS).toContain("provider.version");
    expect(POLICY_KINDS).toContain("host.add");
    for (const ownerOnly of ["credential.propagate", "signin.walkthrough", "policy.change"]) {
      expect(POLICY_KINDS).not.toContain(ownerOnly);
    }
  });

  it("sets one kind, and drops an override that equals the defaults", () => {
    const changed = withKindMode(starting, "agent.configure", { deploy: "automatic" });
    expect(effectiveMode(changed, "agent.configure")).toEqual({
      push: "pull-request",
      deploy: "automatic",
    });
    expect(changed.perKind?.["provider.version"]).toEqual({ push: "merge", deploy: "automatic" });

    const back = withKindMode(changed, "agent.configure", { deploy: "ask" });
    expect(back).toEqual(starting);
    expect(samePolicy(back, starting)).toBe(true);
    expect(samePolicy(changed, starting)).toBe(false);
  });
});
