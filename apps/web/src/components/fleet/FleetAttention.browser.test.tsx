import { fleetViewModel } from "@t3tools/client-runtime/fleet";
import {
  EnvironmentId,
  ProviderDriverKind,
  ProviderInstanceId,
  type FleetHostProvider,
  type FleetHostRecord,
  type FleetMember,
} from "@t3tools/contracts";
import { expect, it } from "vite-plus/test";

import { render } from "../../../test/render";
import { FleetAttentionSection } from "./FleetAttention";
import type { Fleet } from "./useFleet";
import { useFleetOperations } from "./useFleetOperations";

// Join order, not alphabetical: nothing on screen may depend on it.
const NAMES = ["p1", "mack", "apex", "macked"] as const;
const members: FleetMember[] = NAMES.map((name) => ({
  environmentId: EnvironmentId.make(name),
  name,
  origin: `https://${name}.fleet.invalid`,
}));
const agent = (driver: string, fields: Partial<FleetHostProvider>): FleetHostProvider => ({
  instanceId: ProviderInstanceId.make(driver),
  driver: ProviderDriverKind.make(driver),
  enabled: true,
  installed: true,
  auth: { status: "authenticated" },
  ...fields,
});
const view = () =>
  fleetViewModel(
    members,
    NAMES.map((name) => ({
      environmentId: EnvironmentId.make(name),
      name,
      observedAt: "2999-01-01T00:00:00.000Z",
      providers: [
        agent("codex", {
          version: "0.172.0",
          upstreamLatest: "0.174.0",
          auth: { status: name === "mack" ? "unauthenticated" : "authenticated" },
        }),
        agent("claudeAgent", { version: name === "mack" ? "2.1.335" : "2.1.332" }),
      ],
    })) as unknown as FleetHostRecord[],
  );

function Attention({ fleet }: { readonly fleet: Fleet }) {
  const operations = useFleetOperations(fleet);
  return <FleetAttentionSection fleet={fleet} operations={operations} />;
}

it("puts the fleet update first, then one sign-in row per agent, in the spec's words", async () => {
  const fleet: Fleet = {
    fleetClient: null,
    coordinator: EnvironmentId.make("apex"),
    members,
    view: view(),
    error: null,
    refresh: () => undefined,
  };
  await using screen = await render(<Attention fleet={fleet} />);

  await expect.element(screen.getByText("Agent updates available")).toBeVisible();
  await expect.element(screen.getByText("Codex 0.172.0 → 0.174.0")).toBeVisible();
  await expect
    .element(screen.getByRole("button", { name: "Update all agents on every host" }))
    .toBeVisible();
  await expect
    .element(screen.getByText("Signed in on 3 of 4 hosts. mack is missing."))
    .toBeVisible();
  await expect.element(screen.getByRole("button", { name: "Share to mack" })).toBeVisible();
  const text = screen.container.textContent ?? "";
  // The update row comes first.
  expect(text.indexOf("Agent updates available")).toBeLessThan(text.indexOf("Share to mack"));
  for (const gone of ["Ask an agent to update", "Show hosts", "Details", "Checking sign-in"])
    expect(text).not.toContain(gone);
});
