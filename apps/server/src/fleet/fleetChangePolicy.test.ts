import { assert, it } from "@effect/vitest";

import {
  asksBeforeApplying,
  changeModeFor,
  effectiveChangePolicy,
  PRODUCT_DEFAULT_CHANGE_POLICY,
} from "./fleetChangePolicy.ts";

const declared = {
  push: "pull-request" as const,
  deploy: "ask" as const,
  perKind: { "provider.version": { push: "merge" as const, deploy: "automatic" as const } },
};

it("prefers the owner's change, then the declaration, then the product default", () => {
  const override = { push: "merge" as const, deploy: "automatic" as const };
  assert.deepStrictEqual(effectiveChangePolicy({ override, declared }), override);
  assert.deepStrictEqual(effectiveChangePolicy({ override: undefined, declared }), declared);
  assert.deepStrictEqual(
    effectiveChangePolicy({ override: undefined, declared: undefined }),
    PRODUCT_DEFAULT_CHANGE_POLICY,
  );
});

it("lets a kind override the installation's push and deploy modes", () => {
  assert.deepStrictEqual(changeModeFor(declared, "provider.version"), {
    push: "merge",
    deploy: "automatic",
  });
  assert.deepStrictEqual(changeModeFor(declared, "agent.enable"), {
    push: "pull-request",
    deploy: "ask",
  });
  assert.strictEqual(asksBeforeApplying(declared, "agent.enable"), true);
  assert.strictEqual(asksBeforeApplying(declared, "provider.version"), false);
});
