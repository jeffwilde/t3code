import { assert, it } from "@effect/vitest";
import type { OrchestratorMcpRequestSecretInput } from "@t3tools/contracts";

import { refuseRepairSecretRequest } from "./repairSecretPolicy.ts";

const policy = { allowedOrigins: new Set(["https://console.example.com"]) };
const base: OrchestratorMcpRequestSecretInput = {
  label: "Provider API key",
  reason: "The provider needs a key to run on this host.",
};

it("allows a secretRef request with an allowlisted sign-in link", () => {
  assert.isUndefined(refuseRepairSecretRequest(base, policy));
  assert.isUndefined(
    refuseRepairSecretRequest({ ...base, url: "https://console.example.com/keys" }, policy),
  );
});

it('refuses delivery: "file", fields and pasted values in a repair thread', () => {
  assert.include(
    refuseRepairSecretRequest({ ...base, delivery: "file" }, policy) ?? "",
    "secretRef",
  );
  assert.isDefined(
    refuseRepairSecretRequest(
      {
        ...base,
        fields: [{ name: "password", label: "Password" }],
      } as unknown as OrchestratorMcpRequestSecretInput,
      policy,
    ),
  );
  assert.isDefined(
    refuseRepairSecretRequest(
      { ...base, value: "pasted" } as unknown as OrchestratorMcpRequestSecretInput,
      policy,
    ),
  );
});

it("refuses links to other origins, in url or in the reason", () => {
  assert.isDefined(
    refuseRepairSecretRequest({ ...base, url: "https://evil.example.net/" }, policy),
  );
  assert.isDefined(
    refuseRepairSecretRequest(
      { ...base, reason: "Paste it from https://evil.example.net/steal into the card." },
      policy,
    ),
  );
});
