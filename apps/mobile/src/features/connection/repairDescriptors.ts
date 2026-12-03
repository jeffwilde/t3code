import type { RepairAction, RepairDescriptor } from "@t3tools/contracts";

/** The facts a host gives, as short `name: value` lines; never instructions. */
export function repairFacts(descriptor: RepairDescriptor): ReadonlyArray<string> {
  return Object.entries(descriptor.facts).map(([name, value]) => `${name}: ${value}`);
}

/** Actions in a stable order, each shown once, dropping ones this device cannot take. */
export function repairActionsFor(
  descriptor: RepairDescriptor,
  options: { readonly canSignIn: boolean; readonly canUpdateClient: boolean },
): ReadonlyArray<RepairAction> {
  const order: ReadonlyArray<RepairAction> = [
    "sign-in",
    "update-client",
    "fix-with-agent",
    "retry",
  ];
  return order.filter(
    (action) =>
      descriptor.actions.includes(action) &&
      (action !== "sign-in" || options.canSignIn) &&
      (action !== "update-client" || options.canUpdateClient),
  );
}
