import type {
  ChatGptReconnectProfile,
  ChatGptTransferredProfile,
  CredentialScope,
  ProviderAuthInteraction,
  ProviderAuthRespondInput,
  ProviderAuthState,
  ProviderSetupError,
} from "@t3tools/contracts";
import type * as Effect from "effect/Effect";
import type * as Option from "effect/Option";
import type * as Redacted from "effect/Redacted";
import type * as Scope from "effect/Scope";
import type * as Stream from "effect/Stream";

export interface ProviderAuthController {
  readonly credentialBinding?: { readonly owner: "provider" | "t3"; readonly key: string };
  /** The scope this provider's sign-in achieves; its methods may say more on the wire. */
  readonly credentialScope?: CredentialScope;
  readonly reconnectProfile?: (
    methodId: string,
  ) => Effect.Effect<ChatGptReconnectProfile | null, ProviderSetupError>;
  readonly importProfile?: (
    profile: ChatGptTransferredProfile,
    stopSessions: Effect.Effect<void, ProviderSetupError>,
  ) => Effect.Effect<ProviderAuthState, ProviderSetupError>;
  readonly adoptCredentials?: (
    update: Effect.Effect<void, ProviderSetupError>,
    stopSessions: Effect.Effect<void, ProviderSetupError>,
  ) => Effect.Effect<ProviderAuthState, ProviderSetupError>;
  /**
   * For drivers whose key lives in the provider's own home or keyring, such as a Codex `auth.json`
   * API key. Writes only there, wrapped in `adoptCredentials` where the controller has it.
   */
  readonly installStaticCredential?: (
    methodId: string,
    secret: Redacted.Redacted<string>,
    stopSessions: Effect.Effect<void, ProviderSetupError>,
  ) => Effect.Effect<ProviderAuthState, ProviderSetupError>;
  /**
   * This host's own sign-in for `methodId` as a value the fleet can give to another host's copy of
   * the same provider, or none when it holds none. Only for providers whose credential is a file
   * that nothing but the provider's own program reads.
   */
  readonly readSharedCredential?: (
    methodId: string,
  ) => Effect.Effect<Option.Option<Redacted.Redacted<string>>, ProviderSetupError>;
  readonly isChangingCredentials?: Effect.Effect<boolean>;
  readonly invalidate?: Effect.Effect<void>;
  readonly refreshMethods?: Effect.Effect<void>;
  readonly removeMethod?: (
    methodId: string,
  ) => Effect.Effect<ProviderAuthState, ProviderSetupError>;
  readonly withAccess?: <A, E, R>(
    task: Effect.Effect<A, E, R>,
  ) => Effect.Effect<A, E | ProviderSetupError, R | Scope.Scope>;
  readonly start: (
    ownerSessionId: string,
    stopSessions?: Effect.Effect<void, ProviderSetupError>,
    methodId?: string,
    returnUrl?: string,
    callbackMode?: "server" | "client",
    /** The interaction kinds the starting client renders. */
    interactionKinds?: ReadonlyArray<ProviderAuthInteraction["type"]>,
  ) => Effect.Effect<ProviderAuthState, ProviderSetupError>;
  readonly complete: (
    ownerSessionId: string,
    input: { readonly flowId: string; readonly callbackUrl: string },
  ) => Effect.Effect<ProviderAuthState, ProviderSetupError>;
  readonly cancel: (
    ownerSessionId: string,
    flowId: string,
  ) => Effect.Effect<ProviderAuthState, ProviderSetupError>;
  readonly respond?: (
    ownerSessionId: string,
    input: ProviderAuthRespondInput,
  ) => Effect.Effect<ProviderAuthState, ProviderSetupError>;
  readonly logout: (
    stopSessions: Effect.Effect<void, ProviderSetupError>,
  ) => Effect.Effect<ProviderAuthState, ProviderSetupError>;
  readonly subscribe: (ownerSessionId: string) => Stream.Stream<ProviderAuthState>;
  readonly isLogoutPrompt?: (text: string, hasAttachments: boolean) => boolean;
}
