/**
 * An agent that answers a run with an auth error is signed out on this host at once, and phones
 * hear it; nothing waits for a check. Usage reads do the same inside the managed provider.
 */
import type { OrchestrationV2DomainEvent, ProviderInstanceId } from "@t3tools/contracts";
import { isProviderAuthFailureText } from "@t3tools/provider-core/server/failure";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import { forkParked } from "../serverActivation.ts";
import { ProviderRegistry } from "./ProviderRegistry.ts";

/** The instance a run's auth failure signs out, and the agent's own words for it. */
export function signInFailureOf(
  event: OrchestrationV2DomainEvent,
): { readonly instanceId: ProviderInstanceId; readonly reason: string } | undefined {
  if (event.type === "turn-item.updated" && event.payload.type === "error") {
    const { failure } = event.payload;
    if (event.providerInstanceId === undefined || failure.class === "usage_limit") return undefined;
    return isProviderAuthFailureText(failure.message) || isProviderAuthFailureText(failure.code)
      ? { instanceId: event.providerInstanceId, reason: failure.message }
      : undefined;
  }
  if (event.type === "provider-session.updated" && event.payload.status === "error") {
    const reason = event.payload.lastError;
    return reason !== null && isProviderAuthFailureText(reason)
      ? { instanceId: event.payload.providerInstanceId, reason }
      : undefined;
  }
  return undefined;
}

export const layerObserver = Layer.effectDiscard(
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const registry = yield* ProviderRegistry;
    yield* forkParked(
      Stream.runForEach(orchestrator.streamDomainEvents, (event) => {
        const failure = signInFailureOf(event);
        return failure === undefined
          ? Effect.void
          : registry.markSignedOut(failure.instanceId, failure.reason);
      }),
    );
  }),
);
