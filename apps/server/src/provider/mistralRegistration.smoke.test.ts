import {
  ProviderDriverKind,
  defaultInstanceIdForDriver,
  resolveProviderInstanceEnabled,
} from "@t3tools/contracts";
import { assert, describe, it } from "@effect/vitest";

import { BUILT_IN_DRIVERS } from "./builtInDrivers.ts";

describe("Mistral driver registration", () => {
  it("registers the first-class driver beside the SDK providers and leaves it disabled", () => {
    const kinds = BUILT_IN_DRIVERS.map((driver) => driver.driverKind);
    assert.equal(kinds.includes(ProviderDriverKind.make("mistral")), true);
    assert.equal(kinds.includes(ProviderDriverKind.make("cursor")), true);
    assert.equal(kinds.includes(ProviderDriverKind.make("grok")), false);
    const mistral = ProviderDriverKind.make("mistral");
    assert.equal(defaultInstanceIdForDriver(mistral), "mistral");
    assert.equal(
      resolveProviderInstanceEnabled({
        driver: mistral,
        enabled: undefined,
        config: {},
      }),
      false,
    );
  });
});
