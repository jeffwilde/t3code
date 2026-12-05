import type { ProviderAuthInteractionKind } from "@t3tools/contracts";

/**
 * Steps this app shows during a sign-in. A host sends `code` to a client that lists it, so a code
 * the provider page shows is typed back here, and `terminal` only for a method with no code step.
 */
export const APP_INTERACTION_KINDS: ReadonlyArray<ProviderAuthInteractionKind> = [
  "browser",
  "deviceCode",
  "credentials",
  "code",
  "terminal",
];
