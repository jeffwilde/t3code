import type { OrchestrationV2DomainEvent } from "@t3tools/contracts";
import { assert, it } from "@effect/vitest";

import { signInFailureOf } from "./authFailureObserver.ts";

const turnError = (message: string, failureClass = "provider_error") =>
  ({
    type: "turn-item.updated",
    providerInstanceId: "codex",
    payload: {
      type: "error",
      failure: { class: failureClass, message, code: null, retryable: false },
    },
  }) as unknown as OrchestrationV2DomainEvent;

it("signs out the agent whose run failed for its sign-in", () => {
  assert.deepStrictEqual(signInFailureOf(turnError("unexpected status 401 Unauthorized")), {
    instanceId: "codex",
    reason: "unexpected status 401 Unauthorized",
  } as never);
  assert.deepStrictEqual(
    signInFailureOf({
      type: "provider-session.updated",
      payload: {
        providerInstanceId: "claudeAgent",
        status: "error",
        lastError: "OAuth token has expired. Please obtain a new token.",
      },
    } as unknown as OrchestrationV2DomainEvent),
    {
      instanceId: "claudeAgent",
      reason: "OAuth token has expired. Please obtain a new token.",
    } as never,
  );
});

it("leaves usage limits and other failures alone", () => {
  assert.isUndefined(signInFailureOf(turnError("You've hit your usage limit.", "usage_limit")));
  assert.isUndefined(signInFailureOf(turnError("Network error: ECONNRESET")));
  assert.isUndefined(
    signInFailureOf({
      type: "provider-session.updated",
      payload: { providerInstanceId: "codex", status: "running", lastError: "401" },
    } as unknown as OrchestrationV2DomainEvent),
  );
});
