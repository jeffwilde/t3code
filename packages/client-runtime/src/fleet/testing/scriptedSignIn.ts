import {
  FleetError,
  type EnvironmentId,
  type ProviderAuthInteraction,
  type ProviderAuthMethod,
  type ProviderAuthStartInput,
  type ProviderAuthState,
  type ProviderInstanceId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";

import type { FleetRpc } from "../index.ts";

/** A provider as a host advertises it: its methods and the steps each runs. */
export interface ScriptedProvider {
  readonly methods: ReadonlyArray<ProviderAuthMethod>;
  readonly scripts: Readonly<Record<string, ReadonlyArray<ProviderAuthInteraction>>>;
}

export interface ScriptedSignInHost {
  readonly rpc: FleetRpc;
  readonly starts: ReadonlyArray<ProviderAuthStartInput>;
  readonly completions: ReadonlyArray<string>;
  /** The host finishing a step by itself, as a polling sign-in does once the page is done. */
  readonly finishStep: (instanceId: ProviderInstanceId) => Effect.Effect<ProviderAuthState>;
}

const invalid = (detail: string) => new FleetError({ reason: "invalid", detail });

/**
 * Replaces `providerAuth` of a fake `FleetRpc` with hosts that run per-method scripts, so a test
 * drives each provider's real sign-in shape. Every host on `environmentId` serves `providers`.
 */
export const withScriptedSignIns = Effect.fn("ScriptedSignIn.make")(function* (
  rpc: FleetRpc,
  providers: Readonly<Record<string, ScriptedProvider>>,
) {
  const refs = new Map<string, SubscriptionRef.SubscriptionRef<ProviderAuthState>>();
  for (const [instanceId, provider] of Object.entries(providers)) {
    refs.set(
      instanceId,
      yield* SubscriptionRef.make<ProviderAuthState>({
        instanceId: instanceId as ProviderInstanceId,
        phase: "idle",
        flowId: null,
        authorizationUrl: null,
        expiresAt: null,
        message: null,
        methods: provider.methods,
        interaction: null,
      }),
    );
  }
  const starts: Array<ProviderAuthStartInput> = [];
  const completions: Array<string> = [];
  const flows = new Map<string, ReadonlyArray<ProviderAuthInteraction>>();
  let flowCount = 0;

  const refFor = (instanceId: ProviderInstanceId) => {
    const ref = refs.get(instanceId);
    return ref === undefined
      ? Effect.fail(new FleetError({ reason: "not-found", detail: "No such provider." }))
      : Effect.succeed(ref);
  };
  const show = (state: ProviderAuthState, interaction: ProviderAuthInteraction | undefined) =>
    ({
      ...state,
      phase: interaction === undefined ? "succeeded" : "waiting",
      authorizationUrl:
        interaction?.type === "browser" ? interaction.url : (state.authorizationUrl ?? null),
      interaction: interaction ?? null,
    }) satisfies ProviderAuthState;
  const advance = (state: ProviderAuthState) => {
    const script = flows.get(state.flowId ?? "") ?? [];
    const step = script.findIndex((interaction) => interaction.id === state.interaction?.id);
    return show(state, script[step + 1]);
  };

  const scripted: FleetRpc = {
    ...rpc,
    providerAuth: {
      state: (_environmentId: EnvironmentId, instanceId) =>
        Stream.unwrap(Effect.map(refFor(instanceId), SubscriptionRef.changes)),
      start: (_environmentId, input) =>
        Effect.flatMap(refFor(input.instanceId), (ref) =>
          SubscriptionRef.modifyEffect(ref, (current) => {
            starts.push(input);
            const provider = providers[input.instanceId]!;
            const methodId = input.methodId ?? provider.methods.find((m) => m.preferred)?.id;
            const script = methodId === undefined ? undefined : provider.scripts[methodId];
            if (script === undefined) return Effect.fail(invalid("Unknown sign-in method."));
            const kinds = input.interactionKinds;
            const shown = script.filter((interaction) =>
              kinds === undefined ? interaction.type !== "code" : kinds.includes(interaction.type),
            );
            flowCount += 1;
            const flowId = `scripted-flow-${flowCount}`;
            flows.set(flowId, shown);
            const next = show({ ...current, flowId, authorizationUrl: null }, shown[0]);
            return Effect.succeed([next, next] as const);
          }),
        ),
      respond: (_environmentId, input) =>
        Effect.flatMap(refFor(input.instanceId), (ref) =>
          SubscriptionRef.modifyEffect(ref, (current) => {
            if (
              current.flowId !== input.flowId ||
              current.interaction?.id !== input.interactionId
            ) {
              return Effect.fail(invalid("This sign-in is not waiting for that answer."));
            }
            const interaction = current.interaction;
            // A browser page the host watches by itself does not move on when the user consents.
            const waitsForHost =
              interaction.type === "browser" &&
              interaction.acceptsCallback !== true &&
              input.response.type === "browser" &&
              input.response.action === "accept" &&
              interaction.requiresConsent;
            const next = waitsForHost ? current : advance(current);
            return Effect.succeed([next, next] as const);
          }),
        ),
      cancel: (_environmentId, input) =>
        Effect.flatMap(refFor(input.instanceId), (ref) =>
          SubscriptionRef.updateAndGet(ref, (current) =>
            current.flowId === input.flowId
              ? { ...current, phase: "cancelled", interaction: null }
              : current,
          ),
        ),
      complete: (_environmentId, input) =>
        Effect.flatMap(refFor(input.instanceId), (ref) =>
          SubscriptionRef.modifyEffect(ref, (current) => {
            if (current.flowId !== input.flowId || current.interaction?.type !== "browser") {
              return Effect.fail(invalid("No browser step is waiting for a callback."));
            }
            completions.push(input.callbackUrl);
            const next = advance(current);
            return Effect.succeed([next, next] as const);
          }),
        ),
    },
  };

  const host: ScriptedSignInHost = {
    rpc: scripted,
    starts,
    completions,
    finishStep: (instanceId) => SubscriptionRef.updateAndGet(refs.get(instanceId)!, advance),
  };
  return host;
});
