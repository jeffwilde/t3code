import type {
  ChangeDeploy,
  ChangePolicy,
  ChangePush,
  ConfigOwnership,
  RepairKind,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";

import { REPAIR_OUTCOMES } from "./repairPacket.ts";

/** What a repair agent submits with `t3_submit_output`, as `REPAIR_OUTPUT_SCHEMA` describes it. */
export const RepairOutput = Schema.Struct({
  outcome: Schema.Literals(REPAIR_OUTCOMES),
  summary: Schema.String.check(Schema.isMaxLength(2_000)),
  repositoryPath: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(1_024))),
  branch: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(255))),
  commit: Schema.optionalKey(Schema.String.check(Schema.isPattern(/^[0-9a-f]{40}$/))),
  settingsPatch: Schema.optionalKey(Schema.Record(Schema.String, Schema.Json)),
});
export type RepairOutput = typeof RepairOutput.Type;

/**
 * What the server does with an agent's output (HANDOFF 3.10). The agent only proposes: the server
 * pushes with the user's GitHub sign-in and hands the merge to deploy, or applies a settings change
 * as a fleet operation.
 */
export type RepairHandOff =
  | { readonly action: "report"; readonly reason: "diagnosed" | "needs-user" | "fixed" }
  | {
      readonly action: "push";
      readonly repositoryPath: string;
      readonly branch: string;
      readonly commit: string;
      readonly push: ChangePush;
      readonly deploy: ChangeDeploy;
    }
  | {
      readonly action: "settings";
      readonly patch: Readonly<Record<string, Schema.Json>>;
      readonly deploy: ChangeDeploy;
    }
  | { readonly action: "refuse"; readonly reason: string };

/** A branch the agent may propose: never the default branch, never a ref expression. */
const PROPOSABLE_BRANCH = /^(?!-)(?!.*\.\.)(?!.*\/\/)(?!.*\.lock$)[A-Za-z0-9._/-]{1,200}(?<!\/)$/;
const PROTECTED_BRANCHES = new Set(["main", "master", "HEAD"]);

export function effectivePolicy(policy: ChangePolicy, kind: RepairKind) {
  const override = policy.perKind?.[kind];
  return { push: override?.push ?? policy.push, deploy: override?.deploy ?? policy.deploy };
}

export function planRepairHandOff(input: {
  readonly output: RepairOutput;
  readonly kind: RepairKind;
  readonly policy: ChangePolicy;
  readonly configOwnership: ConfigOwnership;
  readonly configRepositoryPath: string | undefined;
}): RepairHandOff {
  const { output } = input;
  const policy = effectivePolicy(input.policy, input.kind);
  switch (output.outcome) {
    case "diagnosed":
    case "needs-user":
    case "fixed":
      return { action: "report", reason: output.outcome };
    case "proposed-branch": {
      if (input.configOwnership !== "declared" || input.configRepositoryPath === undefined) {
        return { action: "refuse", reason: "This host has no configuration repository to change." };
      }
      if (output.repositoryPath !== input.configRepositoryPath) {
        return {
          action: "refuse",
          reason: "The branch is not in the installation's configuration repository.",
        };
      }
      const branch = output.branch;
      if (
        branch === undefined ||
        !PROPOSABLE_BRANCH.test(branch) ||
        PROTECTED_BRANCHES.has(branch)
      ) {
        return { action: "refuse", reason: "The proposed branch name cannot be pushed." };
      }
      if (output.commit === undefined) {
        return { action: "refuse", reason: "The output names no commit to push." };
      }
      return {
        action: "push",
        repositoryPath: input.configRepositoryPath,
        branch,
        commit: output.commit,
        push: policy.push,
        deploy: policy.deploy,
      };
    }
    case "proposed-settings": {
      if (input.configOwnership !== "app-owned") {
        return {
          action: "refuse",
          reason: "Settings on this host change through its configuration repository.",
        };
      }
      if (output.settingsPatch === undefined) {
        return { action: "refuse", reason: "The output names no settings change." };
      }
      return { action: "settings", patch: output.settingsPatch, deploy: policy.deploy };
    }
  }
}
