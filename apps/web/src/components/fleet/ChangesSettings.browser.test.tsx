import { FAKE_FLEET_ALPHA } from "@t3tools/shared/fleetFixtures";
import { expect, it } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { ChangesSettings } from "./ChangesSettings";
import { FleetClientContext } from "./fleetClient";
import { fakeFleetClient } from "./testing/fakeFleetClient";

it("switches one kind of change to deploy at once, and saving asks the owner to sign it", async () => {
  const { client, approvals } = await fakeFleetClient();
  await using screen = await render(
    <FleetClientContext value={client}>
      <ChangesSettings coordinator={FAKE_FLEET_ALPHA} />
    </FleetClientContext>,
  );

  const agentSettings = screen.getByRole("group", { name: "Agent settings" });
  await expect.element(agentSettings).toBeVisible();
  await expect.element(screen.getByText(/deploy without asking you.*Agent versions/)).toBeVisible();
  await agentSettings.getByRole("combobox", { name: "When hosts apply it" }).click();
  await page.getByRole("option", { name: "Deploy at once" }).click();
  await expect.element(screen.getByText(/Agent versions, .*Agent settings/)).toBeVisible();

  await screen.getByRole("button", { name: "Save" }).click();
  await expect.element(screen.getByRole("region", { name: "Fleet change" })).toBeVisible();
  expect(approvals.map((approval) => approval.request)).toEqual([
    {
      kind: "policy.change",
      policy: {
        push: "pull-request",
        deploy: "ask",
        perKind: {
          "provider.version": { push: "merge", deploy: "automatic" },
          "agent.configure": { deploy: "automatic" },
        },
      },
    },
  ]);
});

it("shows each host's last deploy and reverts one through a new change", async () => {
  const { client, approvals } = await fakeFleetClient();
  await using screen = await render(
    <FleetClientContext value={client}>
      <ChangesSettings coordinator={FAKE_FLEET_ALPHA} />
    </FleetClientContext>,
  );

  await expect
    .element(screen.getByText("Deploy of fedcba987654 failed: The service did not restart."))
    .toBeVisible();
  await screen.getByRole("button", { name: "Revert" }).click();
  await expect.element(screen.getByRole("region", { name: "Fleet change" })).toBeVisible();
  expect(approvals[0]?.request).toMatchObject({
    kind: "config.change-request",
    repair: { facts: { revert: "0123456789abcdef" } },
  });
});
