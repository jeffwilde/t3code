import { ProviderInstanceId, type FleetOperationRequest } from "@t3tools/contracts";
import { FAKE_FLEET_ALPHA, FAKE_FLEET_MEMBERS } from "@t3tools/shared/fleetFixtures";
import { expect, it } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { FleetClientContext, type FleetClient } from "./fleetClient";
import { FleetOperationPanel } from "./FleetOperationPanel";
import {
  fakeFleetClient,
  operationPageFinishes,
  startFakeOperation,
} from "./testing/fakeFleetClient";

const codex = ProviderInstanceId.make("codex");

async function setup(request: FleetOperationRequest) {
  const fleet = await fakeFleetClient();
  const operation = await startFakeOperation(fleet.rpc, request);
  return { ...fleet, operationId: operation.id };
}

const panel = (client: FleetClient, operationId: string) => (
  <FleetClientContext value={client}>
    <FleetOperationPanel
      coordinator={FAKE_FLEET_ALPHA}
      operationId={operationId}
      members={FAKE_FLEET_MEMBERS}
      providerLabel="Codex"
    />
  </FleetClientContext>
);

it("signs in once on the coordinator while every other host waits to receive the key", async () => {
  const { rpc, client, operationId } = await setup({
    kind: "credential.propagate",
    instanceId: codex,
    methodId: "api-key",
  });
  await using screen = await render(panel(client, operationId));

  await expect.element(screen.getByText("Receiving…").first()).toBeVisible();
  await expect.element(screen.getByRole("button", { name: "Open sign-in page" })).toBeVisible();
  await operationPageFinishes(rpc, operationId, "fake-browser");
  await screen.getByRole("textbox", { name: "Paste the code the page shows" }).fill("CODE-1");
  await screen.getByRole("button", { name: "Send code" }).click();
  await operationPageFinishes(rpc, operationId, "fake-device-code");
  await screen.getByLabelText("API key").fill("sk-fleet");
  await screen.getByRole("button", { name: "Connect" }).click();
  await operationPageFinishes(rpc, operationId, "fake-terminal");

  await expect.element(screen.getByText("Done on every host")).toBeVisible();
  expect(screen.container.querySelectorAll('[data-host-status="signed-in"]')).toHaveLength(3);
});

it("retries a failed share and does not offer signing in on that host", async () => {
  const fleet = await fakeFleetClient();
  await using screen = await render(panel(fleet.client, "fake-op-share-failed"));

  await expect
    .element(screen.getByText("Couldn't share: The credential does not match the approved one."))
    .toBeVisible();
  expect(screen.container.textContent).not.toContain("Sign in on");
  await screen.getByRole("button", { name: "Retry beta" }).click();

  expect(fleet.approvals.at(-1)).toEqual({
    request: {
      kind: "credential.propagate",
      instanceId: ProviderInstanceId.make("claudeAgent"),
      methodId: "claude-host-login",
      mode: "fleet-replicable",
    },
    hosts: [FAKE_FLEET_ALPHA, FAKE_FLEET_MEMBERS[1]!.environmentId],
  });
});

it("asks first: shows the change and its hosts, and approves with this device's signature", async () => {
  const request: FleetOperationRequest = { kind: "host.add", name: "delta" };
  const { client, approvals, operationId } = await setup(request);
  await using screen = await render(panel(client, operationId));

  const card = page.getByRole("group", { name: "Approve change" });
  await expect.element(card.getByText("Apply host.add")).toBeVisible();
  await expect.element(card.getByText("Hosts: alpha, beta, gamma")).toBeVisible();
  await card.getByRole("button", { name: "Approve" }).click();

  await expect.element(screen.getByText("Done on every host")).toBeVisible();
  expect(approvals).toEqual([
    { request, hosts: FAKE_FLEET_MEMBERS.map((member) => member.environmentId) },
  ]);
});
