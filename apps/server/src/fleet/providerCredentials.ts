/**
 * Provider-held fleet credentials: the provider streams' own stores behind FleetCredentialMethods,
 * W4's Codex custodian behind FleetBrokerCustodian, and the Codex driver's broker client over the
 * fleet API. A method none of them handles keeps using the `env:NAME` instance variable.
 *
 * @module providerCredentials
 */
import {
  EnvironmentId,
  FleetError,
  ProviderSetupError,
  type CredentialScope,
  type ProviderInstanceId,
} from "@t3tools/contracts";
import { CODEX_DEVICE_CODE_METHOD_ID } from "@t3tools/shared/subscriptionAccounts";
import {
  CURSOR_API_KEY_METHOD_ID,
  CURSOR_BROWSER_METHOD_ID,
  CursorKeyRenewals,
  readCursorSharedCredential,
} from "@t3tools/provider-cursor/server";
import {
  readMistralSharedStudioKey,
  readMistralSharedVibeKey,
  STUDIO_API_KEY_METHOD,
  VIBE_DELEGATED_AUTH_METHOD,
} from "@t3tools/provider-mistral/server";
import {
  GROK_BROKERED_METHOD_ID,
  GROK_DEVICE_METHOD_ID,
  GrokBrokerClient,
  GrokCustodian,
  decodeGrokBrokeredToken,
  encodeGrokBrokerBinding,
  encodeGrokBrokeredToken,
  layerGrokCustodian,
} from "@t3tools/provider-grok/server";
import type * as ProviderHost from "@t3tools/provider-core/server/ProviderHost";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import type * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import type * as Path from "effect/Path";
import type { ChildProcessSpawner } from "effect/process";
import * as Redacted from "effect/Redacted";
import * as Ref from "effect/Ref";

import { ANTIGRAVITY_GOOGLE_METHOD_ID } from "../provider/AntigravityAuth.ts";
import * as ProviderAuthService from "../provider/ProviderAuthService.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import {
  layerCustodian as CodexChatGptCustodianLayer,
  CODEX_BROKERED_METHOD_ID,
  CodexChatGptBrokerClient,
  CodexChatGptCustodian,
  decodeCodexBrokeredTokens,
  encodeCodexBrokerBinding,
  encodeCodexBrokeredTokens,
} from "../provider/CodexChatGptBroker.ts";
import {
  CLAUDE_SETUP_TOKEN_METHOD_ID,
  readClaudeOAuthToken,
} from "../provider/ClaudeSetupToken.ts";
import {
  ANTHROPIC_INCLUDED_API,
  INCLUDED_API_KEY_METHOD,
  makeIncludedApiKeyStore,
  OPENAI_INCLUDED_API,
  sharedIncludedApiKeys,
} from "@t3tools/provider-core/server/includedApiKey";
import * as ServerSettings from "../serverSettings.ts";
import { credentialFingerprint } from "./fleetCrypto.ts";
import * as FleetCredentials from "./FleetCredentials.ts";

type ProviderMethod =
  | "antigravity"
  | "claude"
  | "codex-brokered"
  | "cursor"
  | "grok-brokered"
  | "mistral-vibe"
  | "mistral-studio"
  | "included-api";

/**
 * The sign-in each driver shares with the fleet: the method its host prefers for it in fleet
 * builds. A host record publishes it, with the held credential's fingerprint, so an owner's
 * client can approve sharing exactly that credential.
 */
export function sharedSignInMethodOf(
  driver: string,
): { readonly methodId: string; readonly mode: CredentialScope } | undefined {
  switch (driver) {
    case "claudeAgent":
      return { methodId: CLAUDE_SETUP_TOKEN_METHOD_ID, mode: "fleet-replicable" };
    case "cursor":
      return { methodId: CURSOR_BROWSER_METHOD_ID, mode: "fleet-replicable" };
    case "mistral":
      return { methodId: VIBE_DELEGATED_AUTH_METHOD, mode: "fleet-replicable" };
    // The Google sign-in is a file only `agy` reads; each host's agy takes a copy (the install
    // checks that Google accepts it, because rotation of the renewal token is not known).
    case "antigravity":
      return { methodId: ANTIGRAVITY_GOOGLE_METHOD_ID, mode: "fleet-replicable" };
    // xAI rotates the refresh token, so one host keeps it and lends access tokens (broker.ts).
    case "grok":
      return { methodId: GROK_DEVICE_METHOD_ID, mode: "fleet-brokered" };
    case "codex":
      return { methodId: CODEX_DEVICE_CODE_METHOD_ID, mode: "fleet-brokered" };
    default:
      return undefined;
  }
}

/** Which provider store a grant names; the method ids alone are not unique across drivers. */
export function providerMethodOf(
  driver: string,
  grant: FleetCredentials.CredentialGrant,
): ProviderMethod | undefined {
  if (grant.mode === "fleet-brokered") {
    if (driver === "codex") return "codex-brokered";
    if (driver === "grok") return "grok-brokered";
    return undefined;
  }
  if (
    (driver === "claudeAgent" || driver === "codex") &&
    grant.methodId === INCLUDED_API_KEY_METHOD
  )
    return "included-api";
  if (driver === "claudeAgent" && grant.methodId === CLAUDE_SETUP_TOKEN_METHOD_ID) return "claude";
  if (driver === "antigravity" && grant.methodId === ANTIGRAVITY_GOOGLE_METHOD_ID) {
    return "antigravity";
  }
  if (
    driver === "cursor" &&
    (grant.methodId === CURSOR_BROWSER_METHOD_ID || grant.methodId === CURSOR_API_KEY_METHOD_ID)
  ) {
    return "cursor";
  }
  if (driver === "mistral" && grant.methodId === VIBE_DELEGATED_AUTH_METHOD) return "mistral-vibe";
  if (driver === "mistral" && grant.methodId === STUDIO_API_KEY_METHOD) return "mistral-studio";
  return undefined;
}

const failed = (detail: string) => new FleetError({ reason: "failed", detail });
const asFleetError = (error: { readonly message: string }) => failed(error.message);

/** FleetCredentialMethods over the provider streams' own stores and the sign-in service. */
export const layerMethods = Layer.effect(
  FleetCredentials.FleetCredentialMethods,
  Effect.gen(function* () {
    const settings = yield* ServerSettings.ServerSettingsService;
    const auth = yield* ProviderAuthService.ProviderAuthService;
    const registry = yield* ProviderRegistry.ProviderRegistry;
    // The readers need the host's provider services; they run with the context this layer had.
    const context = yield* Effect.context<
      | ProviderHost.ProviderHost
      | FileSystem.FileSystem
      | Path.Path
      | ChildProcessSpawner.ChildProcessSpawner
    >();
    const unreadable = () => failed("This host could not read that sign-in.");

    const methodOf = Effect.fn("FleetProviderCredentials.methodOf")(function* (
      grant: FleetCredentials.CredentialGrant,
    ) {
      const current = yield* settings.getSettings.pipe(Effect.mapError(asFleetError));
      const driver = current.providerInstances[grant.instanceId]?.driver ?? grant.instanceId;
      return { method: providerMethodOf(driver, grant), current };
    });

    const vibeLocation = Effect.fn("FleetProviderCredentials.vibeLocation")(function* (
      instanceId: ProviderInstanceId,
    ) {
      const current = yield* settings.getSettings.pipe(Effect.mapError(asFleetError));
      const own = Object.fromEntries(
        (current.providerInstances[instanceId]?.environment ?? []).flatMap((variable) =>
          typeof variable.value === "string" ? [[variable.name, variable.value]] : [],
        ),
      );
      return {
        environment: { ...(yield* HostProcess.Environment), ...own },
        homeDirectory: yield* HostProcess.HomeDirectory,
        platform: yield* HostProcess.Platform,
      };
    });

    const install = Effect.fn("FleetProviderCredentials.install")(function* (
      instanceId: ProviderInstanceId,
      methodId: string,
      secret: Redacted.Redacted<string>,
    ) {
      yield* auth
        .installStaticCredential({ instanceId, methodId, secret })
        .pipe(Effect.mapError(asFleetError));
      return "installed" as const;
    });

    return FleetCredentials.FleetCredentialMethods.of({
      handles: Effect.fn("FleetProviderCredentials.handles")(function* (grant) {
        return (yield* methodOf(grant)).method !== undefined;
      }),
      read: Effect.fn("FleetProviderCredentials.read")(function* (grant) {
        const { method } = yield* methodOf(grant);
        let secret: Redacted.Redacted<string> | undefined;
        switch (method) {
          case "claude":
            secret = yield* readClaudeOAuthToken(settings, grant.instanceId).pipe(
              Effect.mapError(unreadable),
            );
            break;
          case "antigravity":
            secret = Option.getOrUndefined(
              yield* auth
                .readSharedCredential({ instanceId: grant.instanceId, methodId: grant.methodId })
                .pipe(Effect.mapError(unreadable)),
            );
            break;
          case "cursor":
            secret = yield* readCursorSharedCredential(grant.instanceId).pipe(
              Effect.provideContext(context),
              Effect.mapError(unreadable),
            );
            break;
          case "mistral-studio":
            secret = yield* readMistralSharedStudioKey(grant.instanceId).pipe(
              Effect.provideContext(context),
              Effect.mapError(unreadable),
            );
            break;
          case "included-api": {
            const current = yield* settings.getSettings.pipe(Effect.mapError(asFleetError));
            const instance = current.providerInstances[grant.instanceId];
            const store = yield* makeIncludedApiKeyStore({
              driver: instance?.driver ?? grant.instanceId,
              instanceId: grant.instanceId,
              environment: (instance?.environment ?? []).flatMap((variable) =>
                typeof variable.value === "string" ? [{ ...variable, value: variable.value }] : [],
              ),
              provider: instance?.driver === "codex" ? OPENAI_INCLUDED_API : ANTHROPIC_INCLUDED_API,
            }).pipe(Effect.provideContext(context));
            // Keys from the installation's settings are its own to distribute, not the app's.
            secret = store.configured ? undefined : yield* sharedIncludedApiKeys(store);
            break;
          }
          case "mistral-vibe": {
            const location = yield* vibeLocation(grant.instanceId);
            secret = yield* readMistralSharedVibeKey(location).pipe(
              Effect.provideContext(context),
              Effect.mapError(unreadable),
            );
            break;
          }
          default:
            secret = undefined;
        }
        return Option.fromNullishOr(secret);
      }),
      install: Effect.fn("FleetProviderCredentials.install")(function* (grant, secret) {
        return yield* install(grant.instanceId, grant.methodId, secret);
      }),
      // A provider's own probe, run again now, is the only proof the agent here is signed in.
      verify: Effect.fn("FleetProviderCredentials.verify")(function* (grant) {
        const providers = yield* registry.refreshInstance(grant.instanceId);
        const provider = providers.find((entry) => entry.instanceId === grant.instanceId);
        if (provider?.auth.status === "authenticated") return { signedIn: true as const };
        return {
          signedIn: false as const,
          reason:
            provider === undefined
              ? "the agent is not set up on this host."
              : (provider.message ?? `the agent reports "${provider.auth.status}".`),
        };
      }),
      bindBrokered: Effect.fn("FleetProviderCredentials.bindBrokered")(function* (grant) {
        if (grant.custodian === undefined)
          return yield* failed("A brokered grant names its custodian.");
        const { method } = yield* methodOf(grant);
        const binding = { custodian: grant.custodian, credentialId: grant.credentialId };
        if (method === "grok-brokered") {
          return yield* install(
            grant.instanceId,
            GROK_BROKERED_METHOD_ID,
            Redacted.make(encodeGrokBrokerBinding(binding)),
          );
        }
        return yield* install(
          grant.instanceId,
          CODEX_BROKERED_METHOD_ID,
          Redacted.make(encodeCodexBrokerBinding(binding)),
        );
      }),
    });
  }),
);

/**
 * FleetBrokerCustodian over the provider custodians: W4's for this host's own Codex ChatGPT login,
 * and Grok Build's for its own xAI sign-in.
 */
export const layerCustodian = Layer.effect(
  FleetCredentials.FleetBrokerCustodian,
  Effect.gen(function* () {
    const custodian = yield* CodexChatGptCustodian;
    const grok = yield* GrokCustodian;
    const settings = yield* ServerSettings.ServerSettingsService;
    return FleetCredentials.FleetBrokerCustodian.of({
      issue: Effect.fn("FleetBrokerCustodian.issue")(function* (input) {
        const current = yield* settings.getSettings;
        const driver =
          current.providerInstances[input.grant.instanceId]?.driver ?? input.grant.instanceId;
        if (providerMethodOf(driver, input.grant) === "grok-brokered") {
          const token = yield* grok.issue({
            instanceId: input.grant.instanceId,
            requester: input.requester,
            reason: input.reason,
          });
          return {
            token: Redacted.make(encodeGrokBrokeredToken(token)),
            expiresAt: DateTime.formatIso(DateTime.makeUnsafe(token.expiresAtMs)),
          };
        }
        const tokens = yield* custodian.issue({
          instanceId: input.grant.instanceId,
          requester: input.requester,
          reason: input.reason,
        });
        return { token: Redacted.make(encodeCodexBrokeredTokens(tokens)) };
      }, Effect.mapError(asFleetError)),
      revoke: Effect.fn("FleetBrokerCustodian.revoke")(function* (requester) {
        yield* custodian.revoke(requester);
        yield* grok.revoke(requester);
      }),
    });
  }),
);

/**
 * Where the fleet core leaves its credentials once it starts. Codex instances are built below the
 * fleet core, so their broker client reads it from here, not from a layer above them.
 */
export class FleetCredentialsRelay extends Context.Service<
  FleetCredentialsRelay,
  Ref.Ref<Option.Option<FleetCredentials.FleetCredentials["Service"]>>
>()("t3/fleet/providerCredentials/FleetCredentialsRelay") {}

const notLinked = (instanceId: ProviderInstanceId, detail: string) =>
  new ProviderSetupError({ instanceId, operation: "broker", detail });

/** One relay per server: the fleet core fills it, the provider-side hooks read it. */
export const layerRelay = Layer.effect(
  FleetCredentialsRelay,
  Ref.make(Option.none<FleetCredentials.FleetCredentials["Service"]>()),
);

/** The Codex driver's broker client over the fleet API. */
const layerBrokerClientOverRelay = Layer.effect(
  CodexChatGptBrokerClient,
  Effect.gen(function* () {
    const relay = yield* FleetCredentialsRelay;
    return CodexChatGptBrokerClient.of({
      fetch: Effect.fn("CodexChatGptBrokerClient.fleet.fetch")(function* (request) {
        const credentials = yield* Ref.get(relay);
        if (Option.isNone(credentials)) {
          return yield* notLinked(request.instanceId, "This host's fleet is not running yet.");
        }
        const grant = (yield* credentials.value.grants.pipe(
          Effect.mapError((error) => notLinked(request.instanceId, error.detail)),
        )).find((entry) => entry.grant.credentialId === request.credentialId)?.grant;
        // The binding names a custodian; only the one in this host's own grant is asked.
        if (grant === undefined || grant.custodian !== EnvironmentId.make(request.custodian)) {
          return yield* notLinked(request.instanceId, "No fleet grant names that custodian.");
        }
        const answer = yield* credentials.value
          .fetchBrokered(request.credentialId, request.reason)
          .pipe(Effect.mapError((error) => notLinked(request.instanceId, error.detail)));
        return yield* decodeCodexBrokeredTokens(Redacted.value(answer.token)).pipe(
          Effect.mapError(() =>
            notLinked(request.instanceId, "The custodian's answer was not valid."),
          ),
        );
      }),
    });
  }),
);

/** Grok Build's broker client over the fleet API: a member's grok borrows the custodian's token. */
const layerGrokBrokerClientOverRelay = Layer.effect(
  GrokBrokerClient,
  Effect.gen(function* () {
    const relay = yield* FleetCredentialsRelay;
    return GrokBrokerClient.of({
      fetch: Effect.fn("GrokBrokerClient.fleet.fetch")(function* (request) {
        const credentials = yield* Ref.get(relay);
        if (Option.isNone(credentials)) {
          return yield* notLinked(request.instanceId, "This host's fleet is not running yet.");
        }
        const grant = (yield* credentials.value.grants.pipe(
          Effect.mapError((error) => notLinked(request.instanceId, error.detail)),
        )).find((entry) => entry.grant.credentialId === request.credentialId)?.grant;
        // The binding names a custodian; only the one in this host's own grant is asked.
        if (grant === undefined || grant.custodian !== EnvironmentId.make(request.custodian)) {
          return yield* notLinked(request.instanceId, "No fleet grant names that custodian.");
        }
        const answer = yield* credentials.value
          .fetchBrokered(request.credentialId, request.reason)
          .pipe(Effect.mapError((error) => notLinked(request.instanceId, error.detail)));
        return yield* decodeGrokBrokeredToken(Redacted.value(answer.token)).pipe(
          Effect.mapError(() =>
            notLinked(request.instanceId, "The custodian's answer was not valid."),
          ),
        );
      }),
    });
  }),
);

/** The broker client with its own relay, as tests build it. */
export const layerBrokerClient = layerBrokerClientOverRelay.pipe(Layer.provideMerge(layerRelay));

/** Grok Build's broker client with its own relay, as tests build it. */
export const layerGrokBrokerClient = layerGrokBrokerClientOverRelay.pipe(
  Layer.provideMerge(layerRelay),
);

/**
 * W5's Grok Build renewal hook: when the sign-in host's key is renewed, the fleet core offers the
 * successor to the grant's holders (trust design 7.4 step 5). Forked, so the status check that
 * renewed the key is not held up by the hosts it reaches.
 */
export const layerCursorRenewals = Layer.effect(
  CursorKeyRenewals,
  Effect.gen(function* () {
    const relay = yield* FleetCredentialsRelay;
    const scope = yield* Effect.scope;
    return CursorKeyRenewals.of({
      renewed: Effect.fn("CursorKeyRenewals.fleet.renewed")(function* (event) {
        const credentials = yield* Ref.get(relay);
        if (Option.isNone(credentials)) return;
        yield* credentials.value
          .renewed({
            instanceId: event.instanceId,
            methodId: event.methodId,
            predecessorFingerprint: credentialFingerprint(
              event.methodId,
              Redacted.value(event.predecessor),
            ),
          })
          .pipe(Effect.ignore({ log: true }), Effect.forkIn(scope));
      }),
    });
  }),
);

/**
 * Below the providers: W4's custodian and the Codex broker client (the Codex driver reads both
 * when it builds an instance), and the slots the fleet core reads its seams and credentials from.
 */
export const layerBelowProviders = Layer.mergeAll(
  CodexChatGptCustodianLayer,
  layerGrokCustodian,
  Layer.mergeAll(
    layerBrokerClientOverRelay,
    layerGrokBrokerClientOverRelay,
    layerCursorRenewals,
  ).pipe(Layer.provideMerge(layerRelay)),
  FleetCredentials.layerSeams,
);

/** At the top, once the provider services exist: fills the fleet core's seam slot. */
export const layerFillSeams = Layer.effectDiscard(
  Effect.gen(function* () {
    const seams = yield* FleetCredentials.FleetCredentialSeams;
    const methods = yield* FleetCredentials.FleetCredentialMethods;
    const custodian = yield* FleetCredentials.FleetBrokerCustodian;
    yield* Ref.set(seams, { methods, custodian });
  }),
).pipe(Layer.provide(Layer.merge(layerMethods, layerCustodian)));
