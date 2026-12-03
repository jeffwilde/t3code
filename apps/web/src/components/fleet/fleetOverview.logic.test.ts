import { EnvironmentId, ProviderInstanceId, type ServerProvider } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { overviewAgents } from "./fleetOverview.logic";

const alpha = EnvironmentId.make("alpha");
const beta = EnvironmentId.make("beta");

const provider = (
  instanceId: string,
  status: "authenticated" | "unauthenticated",
  label?: string,
) =>
  ({
    instanceId: ProviderInstanceId.make(instanceId),
    ...(label === undefined ? {} : { displayName: label }),
    enabled: true,
    installed: true,
    auth: { status },
  }) as unknown as ServerProvider;

describe("overviewAgents", () => {
  it("lines each agent up across hosts, by instance, with the host's own label", () => {
    const agents = overviewAgents(
      [alpha, beta],
      new Map([
        [alpha, [provider("codex", "authenticated", "Codex")]],
        [beta, [provider("codex", "unauthenticated"), provider("grok", "authenticated", "Grok")]],
      ]),
    );
    expect(agents).toEqual([
      {
        key: "codex",
        label: "Codex",
        hosts: [
          { environmentId: alpha, status: "ready" },
          { environmentId: beta, status: "signed-out" },
        ],
      },
      {
        key: "grok",
        label: "Grok",
        hosts: [
          { environmentId: alpha, status: "missing" },
          { environmentId: beta, status: "ready" },
        ],
      },
    ]);
  });
});
