import { fleetViewModel } from "@t3tools/client-runtime/fleet";
import {
  FAKE_FLEET_ALPHA,
  FAKE_FLEET_HOST_RECORDS,
  FAKE_FLEET_MEMBERS,
} from "@t3tools/shared/fleetFixtures";
import { expect, it } from "vite-plus/test";

import { render } from "../../../test/render";
import { FleetAttentionSection } from "./FleetAttention";
import { FleetClientContext } from "./fleetClient";
import { fakeFleetClient } from "./testing/fakeFleetClient";
import type { Fleet } from "./useFleet";
import { useFleetOperations } from "./useFleetOperations";

function Attention({ fleet }: { readonly fleet: Fleet }) {
  const operations = useFleetOperations(fleet);
  return <FleetAttentionSection fleet={fleet} operations={operations} />;
}

it("says what is wrong in plain sentences, one button each, with the facts behind Details", async () => {
  const { client, launched } = await fakeFleetClient();
  const fleet: Fleet = {
    fleetClient: client,
    coordinator: FAKE_FLEET_ALPHA,
    members: FAKE_FLEET_MEMBERS,
    view: fleetViewModel(FAKE_FLEET_MEMBERS, FAKE_FLEET_HOST_RECORDS),
    error: null,
    refresh: () => undefined,
  };
  await using screen = await render(
    <FleetClientContext value={client}>
      <Attention fleet={fleet} />
    </FleetClientContext>,
  );

  // One host is named, not counted.
  await expect.element(screen.getByText("Claude is not installed on gamma")).toBeVisible();
  await expect.element(screen.getByText("Grok Build update available")).toBeVisible();
  // No contract keys or raw facts on screen until Details opens them.
  expect(screen.container.textContent).not.toMatch(/provider\.|installed:|nix-store/);
  const update = screen.getByRole("button", { name: "Ask an agent to update" });
  await screen.getByRole("button", { name: "Details" }).last().click();
  await expect.element(screen.getByText(/1\.0\.92 {2}managed by Nix/)).toBeVisible();

  await update.click();
  await expect.poll(() => launched.length).toBe(1);
});
