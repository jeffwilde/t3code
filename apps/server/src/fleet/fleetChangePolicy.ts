/**
 * The installation's change policy (HANDOFF 3.10): how an agent's change reaches the fleet. The
 * declaration sets it, the owner may change it in the app, and that change always asks first.
 */
import type { ChangePolicy } from "@t3tools/contracts";

export interface ChangeMode {
  readonly push: ChangePolicy["push"];
  readonly deploy: ChangePolicy["deploy"];
}

/** Without a declaration a change applies when the owner starts it, as settings saves do today. */
export const PRODUCT_DEFAULT_CHANGE_POLICY: ChangePolicy = {
  push: "pull-request",
  deploy: "automatic",
};

export function effectiveChangePolicy(input: {
  readonly override: ChangePolicy | undefined;
  readonly declared: ChangePolicy | undefined;
}): ChangePolicy {
  return input.override ?? input.declared ?? PRODUCT_DEFAULT_CHANGE_POLICY;
}

/** `kind` is a RepairKind or FleetOperationKind; a kind's own entry overrides the installation's. */
export function changeModeFor(policy: ChangePolicy, kind: string): ChangeMode {
  const specific = policy.perKind?.[kind];
  return {
    push: specific?.push ?? policy.push,
    deploy: specific?.deploy ?? policy.deploy,
  };
}

export function asksBeforeApplying(policy: ChangePolicy, kind: string): boolean {
  return changeModeFor(policy, kind).deploy === "ask";
}
