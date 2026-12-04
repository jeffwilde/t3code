import { EnvironmentId, ProviderInstanceId } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";

import { render } from "../../../test/render";
import { RouteLines, type RouteLine } from "./RouteLines";

const host = (label: string, state: "ready" | "needs-setup") => ({
  environmentId: EnvironmentId.make(label),
  label,
  instanceId: ProviderInstanceId.make("claudeAgent"),
  setup: state === "ready" ? { state } : { state, methodId: "included-api-key" },
  selectable: state === "ready",
});

const plan: RouteLine = {
  id: "plan",
  kind: "plan",
  label: "Plan",
  windowIds: ["weekly"],
  setup: { state: "ready" },
  credentialScope: "fleet-replicable",
  selectable: true,
  windows: [{ id: "weekly", kind: "weekly", label: "Weekly", usedPercent: 40 }],
  hosts: [host("apex", "ready"), host("p1", "ready")],
  hostsDiffer: false,
};
const credit = (hosts: ReturnType<typeof host>[]): RouteLine => ({
  id: "included-api",
  kind: "included-api",
  label: "API credits included with your plan",
  windowIds: ["included-api"],
  setup: { state: "ready" },
  credentialScope: "fleet-replicable",
  selectable: true,
  windows: [
    {
      id: "included-api",
      kind: "monthly",
      label: "API credits",
      usedPercent: 25.5,
      meter: "amount",
      remainingAmount: 74.5,
      allowanceAmount: 100,
      currency: "USD",
    },
  ],
  hosts,
  hostsDiffer: hosts.some((entry) => entry.setup.state !== "ready"),
});

it("reads the API credit as a line of the subscription, choosable once every host has the key", async () => {
  const onPayWith = vi.fn();
  const ready = credit([host("apex", "ready"), host("p1", "ready")]);
  await using screen = await render(
    <RouteLines
      routes={[plan, ready]}
      payingRouteId="plan"
      onPayWith={onPayWith}
      onChange={() => undefined}
      changeLabel="Change how Claude pays"
    />,
  );
  const line = screen.getByRole("listitem", { name: "API credits included with your plan" });
  await expect.element(line.getByText("API credits included with your plan")).toBeVisible();
  await expect.element(line.getByText("$74.50 left of $100 this month")).toBeVisible();
  await line.getByRole("button", { name: "Pay with this" }).click();
  expect(onPayWith).toHaveBeenCalledWith(ready);
});

it("names the hosts that have the key and offers no choice until all do", async () => {
  await using screen = await render(
    <RouteLines
      routes={[plan, credit([host("apex", "ready"), host("p1", "needs-setup")])]}
      payingRouteId="plan"
      onPayWith={() => undefined}
      onChange={() => undefined}
      changeLabel="Change how Claude pays"
    />,
  );
  const line = screen.getByRole("listitem", { name: "API credits included with your plan" });
  await expect
    .element(line.getByText("On apex only · $74.50 left of $100 this month"))
    .toBeVisible();
  expect(line.getByRole("button", { name: "Pay with this" }).query()).toBeNull();
});

it("says plainly that the credit is not set up, and goes back to the plan from the credit", async () => {
  const notSetUp: RouteLine = {
    ...credit([host("apex", "needs-setup")]),
    setup: { state: "needs-setup", methodId: "included-api-key" },
    selectable: false,
    windows: [
      {
        id: "included-api",
        kind: "monthly",
        label: "API credits",
        usedPercent: 0,
        meter: "unreported",
        allowanceAmount: 200,
        currency: "USD",
      },
    ],
    hostsDiffer: false,
  };
  const onChange = vi.fn();
  await using screen = await render(
    <RouteLines
      routes={[plan, notSetUp]}
      payingRouteId="plan"
      onPayWith={() => undefined}
      onChange={onChange}
      changeLabel="Change how Codex pays"
    />,
  );
  await expect.element(screen.getByText("$200 a month. Not set up yet.")).toBeVisible();
  await screen.getByRole("button", { name: "Set up API credits" }).click();
  expect(onChange).toHaveBeenCalled();

  const onPayWith = vi.fn();
  await using paying = await render(
    <RouteLines
      routes={[plan, credit([host("apex", "ready")])]}
      payingRouteId="included-api"
      onPayWith={onPayWith}
      onChange={() => undefined}
      changeLabel="Change how Claude pays"
    />,
  );
  await expect.element(paying.getByText(/^Paying with this/)).toBeVisible();
  await paying.getByRole("button", { name: "Pay with the plan instead" }).click();
  expect(onPayWith).toHaveBeenCalledWith(plan);
});

it("shares a key that only some hosts have, and sets up a credit no host has", async () => {
  const onShare = vi.fn();
  const partial = credit([host("apex", "ready"), host("p1", "needs-setup")]);
  await using screen = await render(
    <RouteLines
      routes={[plan, partial]}
      payingRouteId="plan"
      onPayWith={() => undefined}
      onShare={onShare}
      onChange={() => undefined}
      changeLabel="Change how Claude pays"
    />,
  );
  await screen.getByRole("button", { name: "Share the key with p1" }).click();
  expect(onShare).toHaveBeenCalledWith(partial);

  const onChange = vi.fn();
  await using fresh = await render(
    <RouteLines
      routes={[
        plan,
        {
          ...credit([host("apex", "needs-setup")]),
          setup: { state: "needs-setup", methodId: "included-api-key" },
          windows: [],
        },
      ]}
      payingRouteId="plan"
      onChange={onChange}
      changeLabel="Change how Codex pays"
    />,
  );
  await fresh.getByRole("button", { name: "Set up API credits" }).click();
  expect(onChange).toHaveBeenCalled();
  expect(fresh.getByRole("button", { name: "Change how Codex pays" }).query()).toBeNull();
});
