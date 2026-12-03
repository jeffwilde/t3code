import { assert, it } from "@effect/vitest";
import type { ChangePolicy } from "@t3tools/contracts";
import * as Schema from "effect/Schema";

import { planRepairHandOff, RepairOutput } from "./handOff.ts";

const policy: ChangePolicy = {
  push: "pull-request",
  deploy: "ask",
  perKind: { "provider.version": { push: "merge", deploy: "automatic" } },
};
const declared = {
  kind: "provider.version",
  policy,
  configOwnership: "declared",
  configRepositoryPath: "/srv/config",
} as const;
const commit = "0123456789abcdef0123456789abcdef01234567";
const decode = Schema.decodeUnknownSync(RepairOutput);

it("pushes a provider upgrade branch with the kind's policy", () => {
  const output = decode({
    outcome: "proposed-branch",
    summary: "Bumped the pinned CLI.",
    repositoryPath: "/srv/config",
    branch: "repair/provider-version",
    commit,
  });
  assert.deepStrictEqual(planRepairHandOff({ ...declared, output }), {
    action: "push",
    repositoryPath: "/srv/config",
    branch: "repair/provider-version",
    commit,
    push: "merge",
    deploy: "automatic",
  });
  assert.deepInclude(planRepairHandOff({ ...declared, kind: "settings.change", output }), {
    push: "pull-request",
    deploy: "ask",
  });
});

it("refuses the default branch, another repository and ref expressions", () => {
  for (const [repositoryPath, branch] of [
    ["/srv/config", "main"],
    ["/srv/config", "repair/../../main"],
    ["/srv/config", "-f"],
    ["/home/me/other", "repair/x"],
  ] as const) {
    const output = decode({
      outcome: "proposed-branch",
      summary: "s",
      repositoryPath,
      branch,
      commit,
    });
    assert.strictEqual(planRepairHandOff({ ...declared, output }).action, "refuse");
  }
});

it("applies settings only on app-owned hosts and reports diagnoses", () => {
  const settings = decode({ outcome: "proposed-settings", summary: "s", settingsPatch: { a: 1 } });
  assert.strictEqual(planRepairHandOff({ ...declared, output: settings }).action, "refuse");
  assert.deepStrictEqual(
    planRepairHandOff({ ...declared, configOwnership: "app-owned", output: settings }),
    { action: "settings", patch: { a: 1 }, deploy: "automatic" },
  );
  const diagnosed = decode({ outcome: "diagnosed", summary: "s" });
  assert.deepStrictEqual(planRepairHandOff({ ...declared, output: diagnosed }), {
    action: "report",
    reason: "diagnosed",
  });
});
