import { ProviderInstanceId } from "@t3tools/contracts";
import { FAKE_FLEET_ALPHA } from "@t3tools/shared/fleetFixtures";
import { expect, it, vi } from "vite-plus/test";

import { render } from "../../../test/render";
import { FleetClientContext } from "./fleetClient";
import { FleetSignInPanel } from "./FleetSignInPanel";
import { fakeFleetClient, signInPageFinishes } from "./testing/fakeFleetClient";

const codex = ProviderInstanceId.make("codex");

it("finishes a sign-in the host runs, from this browser, through every kind of step", async () => {
  const tab = { closed: false, opener: null as unknown, location: { href: "" } };
  const open = vi.fn((_url?: string) => tab as unknown as Window);
  const { rpc, client } = await fakeFleetClient({ open });
  await using screen = await render(
    <FleetClientContext value={client}>
      <FleetSignInPanel
        environmentId={FAKE_FLEET_ALPHA}
        instanceId={codex}
        providerLabel="Codex"
        hostLabel="alpha"
      />
    </FleetClientContext>,
  );

  await screen.getByRole("button", { name: "Sign in" }).click();
  await expect.element(screen.getByRole("button", { name: "Open sign-in page" })).toBeVisible();
  // The tab claimed during the click shows the provider's page once the host answers.
  expect(open).toHaveBeenCalledWith("", "_blank");
  expect(tab.location.href).toBe("https://provider.example/sign-in");

  await signInPageFinishes(rpc, codex, "fake-browser");
  await screen.getByRole("textbox", { name: "Paste the code the page shows" }).fill("PASTED-CODE");
  await screen.getByRole("button", { name: "Send code" }).click();

  await expect.element(screen.getByText("ABCD-EFGH")).toBeVisible();
  await signInPageFinishes(rpc, codex, "fake-device-code");

  await screen.getByLabelText("API key").fill("sk-test-value");
  await screen.getByRole("button", { name: "Connect" }).click();
  await expect.element(screen.getByRole("status")).toHaveTextContent("Signed in");
});
