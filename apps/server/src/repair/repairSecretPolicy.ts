import type { OrchestratorMcpRequestSecretInput } from "@t3tools/contracts";

/**
 * A repair agent may ask for a secret only as a one-use `secretRef` that a T3 tool installs, never
 * as a file it can read or a value pasted in chat, and may link only to an allowlisted origin.
 */

const URL_IN_TEXT = /\bhttps?:\/\/[^\s<>()"'`]+/gi;

const originOf = (value: string): string | undefined => {
  try {
    return new URL(value).origin;
  } catch {
    return undefined;
  }
};

export interface RepairSecretPolicy {
  /** Origins a repair thread may send the user to, e.g. a provider's own sign-in page. */
  readonly allowedOrigins: ReadonlySet<string>;
}

/** Undefined when the request may proceed; otherwise the refusal the agent receives. */
export function refuseRepairSecretRequest(
  input: OrchestratorMcpRequestSecretInput,
  policy: RepairSecretPolicy,
): string | undefined {
  if (input.delivery === "file" || input.fields !== undefined) {
    return 'Repair threads receive secrets only as a secretRef. Ask again without `delivery: "file"` or `fields`, and pass the secretRef to the tool that installs it.';
  }
  if (input.value !== undefined) {
    return "Repair threads cannot take pasted secrets. Ask with request_secret so the value goes into a private card.";
  }
  const links = [
    ...(input.url === undefined ? [] : [input.url]),
    ...(input.reason.match(URL_IN_TEXT) ?? []),
  ];
  for (const link of links) {
    const origin = originOf(link);
    if (origin === undefined || !policy.allowedOrigins.has(origin)) {
      return "Repair threads may link only to a provider's own sign-in page. Ask again without that link.";
    }
  }
  return undefined;
}
