import { EnvironmentId, ProviderInstanceId } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";

import { render } from "../../../test/render";
import { RouteLines, type RouteLine, type RouteLineAction } from "./RouteLines";

const alpha = EnvironmentId.make("alpha");
const beta = EnvironmentId.make("beta");

const plan: RouteLine = {
  id: "plan",
  kind: "plan",
  label: "Plan",
  windowIds: ["weekly"],
  setup: { state: "ready" },
  credentialScope: "fleet-brokered",
  selectable: true,
  windows: [{ id: "weekly", kind: "weekly", label: "Weekly", usedPercent: 40 }],
  hosts: [],
  hostsDiffer: false,
};
const includedApi: RouteLine = {
  id: "included-api",
  kind: "included-api",
  label: "API credits",
  windowIds: ["included-api"],
  setup: { state: "ready" },
  credentialScope: "fleet-replicable",
  selectable: true,
  windows: [
    {
      id: "included-api",
      kind: "monthly",
      label: "API credits",
      usedPercent: 25,
      meter: "amount",
      remainingAmount: 75,
      allowanceAmount: 100,
      currency: "USD",
    },
  ],
  hosts: [
    {
      environmentId: alpha,
      label: "alpha",
      instanceId: ProviderInstanceId.make("codex"),
      setup: { state: "ready" },
      selectable: true,
    },
    {
      environmentId: beta,
      label: "beta",
      instanceId: ProviderInstanceId.make("codex"),
      setup: { state: "needs-setup", methodId: "api-key" },
      selectable: false,
    },
  ],
  hostsDiffer: true,
};

it("shows each way the subscription pays as a line inside one card, with what is left", async () => {
  const onAction = vi.fn((_route: RouteLine, _action: RouteLineAction) => undefined);
  await using screen = await render(
    <RouteLines
      routes={[plan, includedApi]}
      defaultRouteId={undefined}
      actionsFor={(route) => (route.id === "included-api" ? ["use-by-default"] : [])}
      onAction={onAction}
    />,
  );

  await expect.element(screen.getByRole("heading", { name: "Ways to pay" })).toBeVisible();
  const planLine = screen.getByRole("listitem", { name: "Plan" });
  await expect.element(planLine.getByText("Used by default · 60% left")).toBeVisible();
  const apiLine = screen.getByRole("listitem", { name: "API credits" });
  await expect
    .element(apiLine.getByText("Ready · ready on 1 of 2 hosts · $75 left of $100 this month"))
    .toBeVisible();

  await apiLine.getByRole("button", { name: "Use by default" }).click();
  expect(onAction).toHaveBeenCalledWith(includedApi, "use-by-default");
});

it("asks for the API key where the plan includes credit and no host has one", async () => {
  const needsKey: RouteLine = {
    ...includedApi,
    setup: { state: "needs-setup", methodId: "included-api-key" },
    selectable: false,
    windows: [],
    hosts: [],
    hostsDiffer: false,
  };
  const onAction = vi.fn((_route: RouteLine, _action: RouteLineAction) => undefined);
  await using screen = await render(
    <RouteLines
      routes={[plan, needsKey]}
      defaultRouteId="plan"
      actionsFor={(route) => (route.id === "included-api" ? ["set-up"] : [])}
      onAction={onAction}
    />,
  );
  const apiLine = screen.getByRole("listitem", { name: "API credits" });
  await expect
    .element(apiLine.getByText("Your plan includes API credits. Add an API key to use them."))
    .toBeVisible();
  await apiLine.getByRole("button", { name: "Add API key" }).click();
  expect(onAction).toHaveBeenCalledWith(needsKey, "set-up");
});
