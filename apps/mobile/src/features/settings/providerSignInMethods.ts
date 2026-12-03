import type {
  ProviderAuthInteractionKind,
  ProviderAuthMethod,
  ProviderAuthMethodRequirement,
} from "@t3tools/contracts";

/**
 * Steps the phone renders. `code` goes first in meaning, not order: a host sends `code` to a client
 * that lists it, and `terminal` only for a method that has no code step.
 */
export const PHONE_INTERACTION_KINDS: ReadonlyArray<ProviderAuthInteractionKind> = [
  "browser",
  "deviceCode",
  "credentials",
  "code",
  "terminal",
];

// The phone's sign-in sheet takes a loopback callback before it leaves the device.
const PHONE_CAPABILITIES: ReadonlySet<ProviderAuthMethodRequirement> = new Set(["loopbackCapture"]);

/** True when the host described its methods for remote clients. Older hosts describe none. */
export function methodsCarryHints(methods: ReadonlyArray<ProviderAuthMethod>): boolean {
  return methods.some(
    (method) =>
      method.remoteCapable !== undefined ||
      method.preferred !== undefined ||
      method.requires !== undefined ||
      method.credentialScope !== undefined,
  );
}

/** Methods the phone can run: the UI half works off the host and the phone meets its needs. */
export function phoneSignInMethods(
  methods: ReadonlyArray<ProviderAuthMethod>,
): ReadonlyArray<ProviderAuthMethod> {
  const usable = methods.filter(
    (method) =>
      method.type !== "terminal" &&
      method.remoteCapable !== false &&
      (method.requires ?? []).every((need) => PHONE_CAPABILITIES.has(need)),
  );
  // Preferred first, then shared credentials before per-host ones, otherwise host order.
  const rank = (method: ProviderAuthMethod) =>
    (method.preferred === true ? 0 : 4) +
    (method.credentialScope === "fleet-replicable"
      ? 0
      : method.credentialScope === "fleet-brokered"
        ? 1
        : 2);
  return usable
    .map((method, index) => ({ method, index }))
    .sort((left, right) => rank(left.method) - rank(right.method) || left.index - right.index)
    .map(({ method }) => method);
}
