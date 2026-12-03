import {
  OrchestratorMcpFailure,
  SecretRef,
  type PreviewAutomationTypeInput,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";

import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as SecretRequests from "../../../secrets/SecretRequests.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";

/** A typed field, not a document. Longer values are refused before they reach the page. */
export const BLIND_TYPE_MAX_CHARS = 16_384;

const invalid = (message: string) =>
  new OrchestratorMcpFailure({ code: "invalid_request", message });

const rejectBlindValue = (value: string) => {
  if (value.length === 0) return invalid("That value is empty, so nothing was typed.");
  if (value.includes("\0")) return invalid("That value contains a NUL byte, so nothing was typed.");
  if (value.length > BLIND_TYPE_MAX_CHARS) {
    return invalid(
      `That value is longer than ${BLIND_TYPE_MAX_CHARS} characters, so nothing was typed.`,
    );
  }
  return undefined;
};

const readSecret = Effect.fn("PreviewToolkit.readTypeSecret")(function* (ref: string) {
  const scope = yield* McpInvocationContext.requireThreadMcpCapability("preview");
  const threads = yield* ThreadManagementService.ThreadManagementService;
  const shell = yield* threads
    .getThreadShell(scope.thread.threadId)
    .pipe(
      Effect.mapError(() => invalid("Could not load this thread, so the secret was not used.")),
    );
  if (shell === null)
    return yield* invalid("This thread no longer exists, so the secret was not used.");
  const secrets = yield* SecretRequests.SecretRequests;
  return yield* secrets
    .consume({ ref: SecretRef.make(ref), projectId: shell.projectId })
    .pipe(Effect.mapError((error) => invalid(error.message)));
});

/** Resolves `secretRef` to `text` for the page. The value is not logged or returned. */
export const resolvePreviewTypeInput = Effect.fn("PreviewToolkit.resolveTypeText")(function* (
  input: PreviewAutomationTypeInput,
) {
  const { text, secretRef, ...rest } = input;
  if (text !== undefined) return { ...rest, text };
  if (secretRef === undefined) {
    return yield* invalid("Provide exactly one of text or secretRef.");
  }
  const value = yield* readSecret(secretRef);
  const rejected = rejectBlindValue(value);
  if (rejected) return yield* rejected;
  return { ...rest, text: value };
});
