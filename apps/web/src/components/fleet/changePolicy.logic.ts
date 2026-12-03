import {
  FleetOperationKind,
  RepairKind,
  type ChangeDeploy,
  type ChangePolicy,
  type ChangePush,
} from "@t3tools/contracts";

/**
 * Owner approvals, not agent changes (trust design 5.4): credentials, sign-ins and the policy
 * itself, so the policy has no say over them.
 */
const OWNER_ONLY = new Set<string>([
  "credential.propagate",
  "credential.rotate",
  "signin.walkthrough",
  "policy.change",
]);

/** Every kind of change an agent can propose, in the contracts' order, each listed once. */
export const POLICY_KINDS: ReadonlyArray<string> = [
  ...new Set<string>([...RepairKind.literals, ...FleetOperationKind.literals]),
].filter((kind) => !OWNER_ONLY.has(kind));

export function effectiveMode(
  policy: ChangePolicy,
  kind: string,
): { readonly push: ChangePush; readonly deploy: ChangeDeploy } {
  const override = policy.perKind?.[kind];
  return { push: override?.push ?? policy.push, deploy: override?.deploy ?? policy.deploy };
}

/** Sets one kind's modes; an override equal to the defaults is dropped, so the policy stays small. */
export function withKindMode(
  policy: ChangePolicy,
  kind: string,
  mode: { readonly push?: ChangePush; readonly deploy?: ChangeDeploy },
): ChangePolicy {
  const current = effectiveMode(policy, kind);
  const push = mode.push ?? current.push;
  const deploy = mode.deploy ?? current.deploy;
  const { [kind]: _replaced, ...others } = policy.perKind ?? {};
  const override = {
    ...(push === policy.push ? {} : { push }),
    ...(deploy === policy.deploy ? {} : { deploy }),
  };
  const perKind = Object.keys(override).length === 0 ? others : { ...others, [kind]: override };
  return {
    push: policy.push,
    deploy: policy.deploy,
    ...(Object.keys(perKind).length === 0 ? {} : { perKind }),
  };
}

export function withDefaults(
  policy: ChangePolicy,
  mode: { readonly push?: ChangePush; readonly deploy?: ChangeDeploy },
): ChangePolicy {
  return { ...policy, push: mode.push ?? policy.push, deploy: mode.deploy ?? policy.deploy };
}

export function samePolicy(left: ChangePolicy, right: ChangePolicy): boolean {
  return POLICY_KINDS.every((kind) => {
    const a = effectiveMode(left, kind);
    const b = effectiveMode(right, kind);
    return a.push === b.push && a.deploy === b.deploy;
  });
}
