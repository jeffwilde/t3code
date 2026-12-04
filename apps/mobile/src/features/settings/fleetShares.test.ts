import { EnvironmentId } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";

vi.mock("expo-secure-store", () => ({
  getItemAsync: vi.fn(async () => null),
  setItemAsync: vi.fn(async () => undefined),
}));

import {
  fleetShares,
  hydrateFleetShares,
  rememberFleetShare,
  resetFleetSharesForTest,
  type FleetShareStorage,
} from "./fleetShares";

it("still knows a share that left hosts behind after the app restarts", async () => {
  const saved = new Map<string, string>();
  const disk: FleetShareStorage = {
    getItemAsync: async (key) => saved.get(key) ?? null,
    setItemAsync: async (key, value) => {
      saved.set(key, value);
    },
  };
  await hydrateFleetShares(disk);
  const apex = EnvironmentId.make("apex");
  await rememberFleetShare({ instanceId: "mistral", operationId: "fleet-old", via: apex });
  await rememberFleetShare({ instanceId: "mistral", operationId: "fleet-b547ce42", via: apex });
  await rememberFleetShare({ instanceId: "codex", operationId: "fleet-codex", via: apex });

  resetFleetSharesForTest(); // the app restarts
  expect(fleetShares()).toEqual([]);
  await hydrateFleetShares(disk);
  expect(fleetShares()).toEqual([
    { instanceId: "codex", operationId: "fleet-codex", via: apex },
    { instanceId: "mistral", operationId: "fleet-b547ce42", via: apex },
  ]);
});

it("ignores a saved value it cannot read", async () => {
  resetFleetSharesForTest();
  await hydrateFleetShares({
    getItemAsync: async () => "{not json",
    setItemAsync: async () => undefined,
  });
  expect(fleetShares()).toEqual([]);
});
