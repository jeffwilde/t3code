import type {
  CredentialScope,
  ProviderAuthInteraction,
  ProviderAuthMethod,
  ProviderAuthState,
} from "@t3tools/contracts";

import type { FleetPlatformAdapter } from "./index.ts";
import { isLoopbackAuthorization, providerSignInUrl } from "./signInNavigation.ts";

/**
 * Sign-in logic every client shares. Nothing here names a provider: a host says which methods it
 * offers and what each needs (S8), and the client's platform says what it can do.
 */

/** What this client's platform can do for a sign-in. */
export interface SignInCapabilities {
  /** The platform catches a provider's loopback redirect itself (desktop IPC, phone web view). */
  readonly captureLoopback: boolean;
}

export const signInCapabilities = (platform: FleetPlatformAdapter): SignInCapabilities => ({
  captureLoopback: platform.captureLoopback !== undefined,
});

type MethodFlags = Pick<ProviderAuthMethod, "id" | "preferred" | "remoteCapable" | "requires">;

// Requirements this client does not know of fail closed.
const meetsRequirements = (method: MethodFlags, capabilities: SignInCapabilities) =>
  (method.requires ?? []).every(
    (requirement) => requirement === "loopbackCapture" && capabilities.captureLoopback,
  );

/**
 * The methods this client can finish from a device other than the host: the host did not mark
 * them host-only, and the platform meets what they require.
 */
export function usableSignInMethods<Method extends MethodFlags>(
  methods: ReadonlyArray<Method>,
  capabilities: SignInCapabilities,
): ReadonlyArray<Method> {
  return methods.filter(
    (method) => method.remoteCapable !== false && meetsRequirements(method, capabilities),
  );
}

export type SignInMethodChoice<Method> =
  | { readonly kind: "method"; readonly method: Method }
  /** An older host that does not mark its methods: start without a method and let it choose. */
  | { readonly kind: "host-default" }
  /** Nothing this client can run. */
  | { readonly kind: "none" };

/** The method a plain "Sign in" starts: the host's preferred one, else the first usable one. */
export function defaultSignInMethod<Method extends MethodFlags>(
  methods: ReadonlyArray<Method> | undefined,
  capabilities: SignInCapabilities,
): SignInMethodChoice<Method> {
  if (methods === undefined) return { kind: "host-default" };
  const marked = methods.some(
    (method) =>
      method.preferred !== undefined ||
      method.remoteCapable !== undefined ||
      method.requires !== undefined,
  );
  if (!marked) return methods.length === 0 ? { kind: "none" } : { kind: "host-default" };
  const usable = usableSignInMethods(methods, capabilities);
  const chosen = usable.find((method) => method.preferred === true) ?? usable[0];
  return chosen === undefined ? { kind: "none" } : { kind: "method", method: chosen };
}

/** Where a method's credential lives once signed in; an unmarked method is per host. */
export const signInMethodScope = (method: Pick<ProviderAuthMethod, "credentialScope">) =>
  method.credentialScope ?? "per-host";

/**
 * True when one sign-in serves the whole fleet: the host shares the credential (copied or brokered),
 * so the UI starts a `credential.propagate` operation instead of a sign-in per host.
 */
export const isFleetWideScope = (scope: CredentialScope | undefined) =>
  scope === "fleet-replicable" || scope === "fleet-brokered";

/** One screen of a sign-in, as every client draws it. */
export type SignInStep =
  | { readonly step: "idle" }
  | { readonly step: "starting" }
  | {
      readonly step: "browser";
      readonly interactionId: string;
      readonly url: string;
      readonly requiresConsent: boolean;
      /**
       * `loopback`: the platform catches the redirect and hands it back; `paste`: the user pastes
       * the address the page ended on; `none`: the host finishes by itself.
       */
      readonly callback: "loopback" | "paste" | "none";
    }
  | {
      readonly step: "device-code";
      readonly interactionId: string;
      readonly url: string;
      readonly userCode: string;
    }
  | {
      readonly step: "code";
      readonly interactionId: string;
      readonly url: string | null;
      readonly label: string | null;
      readonly format: string | null;
    }
  | {
      readonly step: "credentials";
      readonly interactionId: string;
      readonly fields: ReadonlyArray<{
        readonly name: string;
        readonly label: string;
        readonly secret: boolean;
      }>;
    }
  | { readonly step: "verifying" }
  | { readonly step: "succeeded" }
  | { readonly step: "cancelled" }
  | { readonly step: "expired" }
  | { readonly step: "failed"; readonly message: string | null };

function interactionStep(
  interaction: ProviderAuthInteraction,
  state: ProviderAuthState,
  capabilities: SignInCapabilities,
): SignInStep {
  switch (interaction.type) {
    case "browser": {
      const loopback = isLoopbackAuthorization(interaction.url);
      return {
        step: "browser",
        interactionId: interaction.id,
        url: interaction.url,
        requiresConsent: interaction.requiresConsent,
        callback:
          interaction.acceptsCallback !== true
            ? "none"
            : capabilities.captureLoopback && loopback
              ? "loopback"
              : "paste",
      };
    }
    case "deviceCode":
      return {
        step: "device-code",
        interactionId: interaction.id,
        url: interaction.url,
        userCode: interaction.userCode,
      };
    case "code":
      return {
        step: "code",
        interactionId: interaction.id,
        url: interaction.url ?? state.authorizationUrl,
        label: interaction.label,
        format: interaction.format ?? null,
      };
    case "credentials":
      return { step: "credentials", interactionId: interaction.id, fields: interaction.fields };
    case "terminal":
      // An older host that only speaks terminal: show its one sign-in page and a code field that
      // types into the host's prompt, so no client needs a terminal (S3).
      return {
        step: "code",
        interactionId: interaction.id,
        url: providerSignInUrl(interaction.output) ?? state.authorizationUrl,
        label: null,
        format: null,
      };
  }
}

/**
 * The screen to draw for a sign-in state. `nowMs` decides expiry from the host's `expiresAt`, so no
 * client matches failure text.
 */
export function signInStep(
  state: ProviderAuthState | undefined,
  capabilities: SignInCapabilities,
  nowMs: number,
): SignInStep {
  if (state === undefined) return { step: "idle" };
  const expired =
    state.expiresAt !== null && Date.parse(state.expiresAt) <= nowMs && state.flowId !== null;
  switch (state.phase) {
    case "idle":
      return { step: "idle" };
    case "starting":
      return { step: "starting" };
    case "verifying":
      return { step: "verifying" };
    case "succeeded":
      return { step: "succeeded" };
    case "cancelled":
      return { step: "cancelled" };
    case "failed":
      return expired ? { step: "expired" } : { step: "failed", message: state.message };
    case "waiting":
      if (expired) return { step: "expired" };
      return state.interaction === null || state.interaction === undefined
        ? { step: "verifying" }
        : interactionStep(state.interaction, state, capabilities);
  }
}

/**
 * Turns what the user typed into the answer a step takes. A terminal step gets the code followed by
 * Return, as the host's prompt expects.
 */
export function codeResponse(interaction: ProviderAuthInteraction, value: string) {
  const code = value.trim();
  return interaction.type === "terminal"
    ? ({ type: "terminal", data: `${code}\r` } as const)
    : ({ type: "code", value: code } as const);
}
