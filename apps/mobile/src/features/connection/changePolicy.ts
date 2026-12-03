import type { ChangeDeploy, ChangePolicy, ChangePush } from "@t3tools/contracts";

export type ChangePolicyField = "push" | "deploy";

export interface ChangePolicyEntry {
  /** Null for the installation's default. */
  readonly kind: string | null;
  readonly push: ChangePush;
  readonly deploy: ChangeDeploy;
  readonly inherited: { readonly push: boolean; readonly deploy: boolean };
}

/** The default, then each kind the policy names, with what it inherits from the default. */
export function changePolicyEntries(
  policy: ChangePolicy,
  kinds: ReadonlyArray<string>,
): ReadonlyArray<ChangePolicyEntry> {
  const perKind = policy.perKind ?? {};
  const named = [...new Set([...kinds, ...Object.keys(perKind)])];
  return [
    {
      kind: null,
      push: policy.push,
      deploy: policy.deploy,
      inherited: { push: false, deploy: false },
    },
    ...named.map((kind) => {
      const own = perKind[kind] ?? {};
      return {
        kind,
        push: own.push ?? policy.push,
        deploy: own.deploy ?? policy.deploy,
        inherited: { push: own.push === undefined, deploy: own.deploy === undefined },
      };
    }),
  ];
}

/** The policy with one setting changed. A kind set back to the default stops overriding it. */
export function withChangePolicySetting(
  policy: ChangePolicy,
  kind: string | null,
  field: ChangePolicyField,
  value: ChangePush | ChangeDeploy,
): ChangePolicy {
  if (kind === null) return { ...policy, [field]: value };
  const perKind = { ...policy.perKind };
  const { [field]: _previous, ...rest } = perKind[kind] ?? {};
  const own = value === policy[field] ? rest : { ...rest, [field]: value };
  if (Object.keys(own).length === 0) delete perKind[kind];
  else perKind[kind] = own;
  const { perKind: _old, ...base } = policy;
  return Object.keys(perKind).length === 0 ? base : { ...base, perKind };
}
