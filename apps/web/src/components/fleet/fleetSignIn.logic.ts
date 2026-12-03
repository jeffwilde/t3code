import type { FleetPlatformAdapter } from "@t3tools/client-runtime/fleet";
import type {
  ProviderAuthInteraction,
  ProviderAuthMethod,
  ProviderAuthState,
} from "@t3tools/contracts";

/** Methods this device can finish, the provider's preferred one first. */
export function availableSignInMethods(
  methods: ReadonlyArray<ProviderAuthMethod> | undefined,
  platform: Pick<FleetPlatformAdapter, "captureLoopback">,
): ReadonlyArray<ProviderAuthMethod> {
  const canCapture = platform.captureLoopback !== undefined;
  return (methods ?? [])
    .filter((method) => canCapture || !(method.requires ?? []).includes("loopbackCapture"))
    .toSorted((left, right) => Number(right.preferred === true) - Number(left.preferred === true));
}

export type SignInStep =
  | { readonly kind: "idle" }
  | { readonly kind: "working" }
  | { readonly kind: "succeeded" }
  | { readonly kind: "failed"; readonly message: string | null }
  | {
      readonly kind: "interaction";
      readonly interaction: ProviderAuthInteraction;
      /** This device receives the page's redirect itself (desktop loopback). */
      readonly capture: boolean;
      /** The host takes the address the page ends on, pasted here. */
      readonly pasteCallback: boolean;
    };

export function signInStep(
  state: ProviderAuthState | null,
  platform: Pick<FleetPlatformAdapter, "captureLoopback">,
): SignInStep {
  if (state === null) return { kind: "idle" };
  switch (state.phase) {
    case "starting":
    case "verifying":
      return { kind: "working" };
    case "succeeded":
      return { kind: "succeeded" };
    case "failed":
      return { kind: "failed", message: state.message };
    case "idle":
    case "cancelled":
      return { kind: "idle" };
    case "waiting": {
      const interaction = state.interaction;
      if (interaction === undefined || interaction === null) return { kind: "working" };
      const acceptsCallback =
        interaction.type === "browser" && interaction.acceptsCallback === true;
      const capture = acceptsCallback && platform.captureLoopback !== undefined;
      return {
        kind: "interaction",
        interaction,
        capture,
        pasteCallback: acceptsCallback && !capture,
      };
    }
  }
}
