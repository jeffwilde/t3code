import type { ChangePolicy } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { changePolicyEntries, withChangePolicySetting } from "./changePolicy";

const policy: ChangePolicy = {
  push: "pull-request",
  deploy: "ask",
  perKind: { "agent.enable": { deploy: "automatic" } },
};

describe("change policy", () => {
  it("lists the default and every kind with what it inherits", () => {
    expect(changePolicyEntries(policy, ["settings.change"])).toEqual([
      {
        kind: null,
        push: "pull-request",
        deploy: "ask",
        inherited: { push: false, deploy: false },
      },
      {
        kind: "settings.change",
        push: "pull-request",
        deploy: "ask",
        inherited: { push: true, deploy: true },
      },
      {
        kind: "agent.enable",
        push: "pull-request",
        deploy: "automatic",
        inherited: { push: true, deploy: false },
      },
    ]);
  });

  it("changes the default or one kind, and drops an override set back to the default", () => {
    expect(withChangePolicySetting(policy, null, "push", "merge")).toEqual({
      ...policy,
      push: "merge",
    });
    expect(withChangePolicySetting(policy, "settings.change", "push", "merge")).toEqual({
      ...policy,
      perKind: { ...policy.perKind, "settings.change": { push: "merge" } },
    });
    expect(withChangePolicySetting(policy, "agent.enable", "deploy", "ask")).toEqual({
      push: "pull-request",
      deploy: "ask",
    });
  });
});
