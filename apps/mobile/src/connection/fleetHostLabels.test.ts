import { describe, expect, it } from "vite-plus/test";

import { withFleetHostLabels } from "./fleetHostLabels";

describe("withFleetHostLabels", () => {
  it("names saved hosts as they report themselves, lowercase, and changes nothing else", () => {
    const saved = {
      version: 1,
      environments: [
        {
          environmentId: "f6d739a4",
          target: {
            _tag: "BearerConnectionTarget",
            label: "Macked",
            httpBaseUrl: "https://Macked.x",
          },
          routes: [{ target: { label: "Macked", connectionId: "Conn-1" } }],
        },
        { environmentId: "apex", target: { label: "apex" } },
      ],
    };
    expect(withFleetHostLabels(saved)).toEqual({
      version: 1,
      environments: [
        {
          environmentId: "f6d739a4",
          target: {
            _tag: "BearerConnectionTarget",
            label: "macked",
            httpBaseUrl: "https://Macked.x",
          },
          routes: [{ target: { label: "macked", connectionId: "Conn-1" } }],
        },
        { environmentId: "apex", target: { label: "apex" } },
      ],
    });
  });
});
