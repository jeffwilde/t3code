import { EnvironmentId } from "@t3tools/contracts";
import { FAKE_FLEET_ALPHA } from "@t3tools/shared/fleetFixtures";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { FleetClientContext } from "./fleetClient";
import { FleetView } from "./FleetView";
import { fakeFleetClient } from "./testing/fakeFleetClient";

const delta = EnvironmentId.make("host-delta");

async function renderFleet() {
  const fleet = await fakeFleetClient();
  const makeDefault = vi.fn((_environmentId: EnvironmentId) => undefined);
  const screen = await render(
    <FleetClientContext value={fleet.client}>
      <FleetView
        coordinator={FAKE_FLEET_ALPHA}
        defaultHost={FAKE_FLEET_ALPHA}
        onMakeDefault={makeDefault}
        connectedHosts={[
          { environmentId: delta, label: "delta", origin: "https://delta.fleet.invalid" },
        ]}
      />
    </FleetClientContext>,
  );
  return { ...fleet, screen, makeDefault };
}

it("shows every host and each agent on them, and enables a missing agent on the whole fleet", async () => {
  const { screen, approvals, makeDefault } = await renderFleet();
  await using _screen = screen;

  await expect.element(screen.getByText("alpha", { exact: true })).toBeVisible();
  await expect.element(screen.getByText("gamma", { exact: true })).toBeVisible();
  const mistral = screen.getByRole("listitem", { name: "mistral" });
  await expect.element(mistral.getByText(/^beta: Ready/)).toBeVisible();
  await expect.element(mistral.getByText("gamma: Not on this host")).toBeVisible();

  await mistral.getByRole("button", { name: "Enable on fleet" }).click();
  await expect.element(screen.getByRole("region", { name: "Fleet change" })).toBeVisible();
  expect(approvals.map((approval) => approval.request)).toEqual([
    { kind: "agent.enable", driver: "mistral" },
  ]);

  await screen.getByRole("button", { name: "Make default" }).first().click();
  expect(makeDefault).toHaveBeenCalledOnce();
});

it("signs in host by host when no shared sign-in is offered, and starts a fix as a thread", async () => {
  const { screen, launched, approvals } = await renderFleet();
  await using _screen = screen;

  await screen
    .getByRole("listitem", { name: "codex" })
    .getByRole("button", { name: "Sign in" })
    .click();
  await expect.element(screen.getByText("Needs sign-in").first()).toBeVisible();
  expect(approvals[0]?.request).toMatchObject({ kind: "signin.walkthrough" });

  await screen
    .getByRole("listitem", { name: "cursor" })
    .getByRole("button", { name: "Fix" })
    .click();
  await vi.waitFor(() => expect(launched).toHaveLength(1));
  expect(launched[0]?.projectRef).toEqual({ kind: "scratch", environmentId: FAKE_FLEET_ALPHA });
});

it("adds a host this device already paired to the fleet, asking first", async () => {
  const { screen, approvals } = await renderFleet();
  await using _screen = screen;

  await screen.getByRole("button", { name: "Add to fleet" }).click();
  await expect.element(page.getByRole("group", { name: "Approve change" })).toBeVisible();
  expect(approvals[0]?.request).toEqual({
    kind: "host.add",
    member: { environmentId: delta, name: "delta", origin: "https://delta.fleet.invalid" },
  });
});
