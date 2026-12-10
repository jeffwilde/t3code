import * as NodeModule from "node:module";
import { expect, it, vi } from "vite-plus/test";

const requireFromNative = NodeModule.createRequire(
  NodeModule.createRequire(import.meta.url).resolve("@react-navigation/native/package.json"),
);
const { getStateFromPath } = requireFromNative("@react-navigation/core") as {
  readonly getStateFromPath: typeof import("@react-navigation/native").getStateFromPath;
};

vi.mock("react-native", () => ({
  AppState: { addEventListener: vi.fn() },
  Dimensions: { get: () => ({ width: 400, height: 800 }) },
  Platform: { OS: "android" },
}));
const expoLinking = await vi.hoisted(async () => {
  const { createRequire } = await import("node:module");
  const packageJson = createRequire(import.meta.url).resolve("expo-linking/package.json");
  return {
    createURL: packageJson.replace(/package\.json$/, "build/createURL.js"),
    modulesCore: createRequire(packageJson).resolve("expo-modules-core"),
  };
});
vi.mock(expoLinking.modulesCore, () => ({
  Platform: { select: (options: { readonly android?: unknown }) => options.android },
}));
vi.mock("expo-constants", () => ({
  default: { executionEnvironment: "bare", expoConfig: { scheme: "t3code-dev" } },
  ExecutionEnvironment: { Bare: "bare", Standalone: "standalone", StoreClient: "storeClient" },
}));
vi.mock("expo/internal/bundle-origin", () => ({ getBundleOrigin: () => null }));
vi.mock("expo-linking", () => import(expoLinking.createURL));
vi.mock("../../../persistence/imperative", () => ({
  loadPreferences: async () => ({
    workspaceSelections: {
      threads: { environmentId: "environment-1", threadId: "thread-left-behind" },
      resumePath: "/settings/provider-accounts",
    },
  }),
  savePreferencesPatch: async () => undefined,
}));
vi.mock("../../../native/native-layout-metrics", () => ({
  currentNativeLayoutMetrics: () => null,
  firstNativeLayoutMetrics: async () => null,
}));
vi.mock("../../../native/NativeWorkspaceColumns", () => ({
  NATIVE_METRICS_TIMEOUT_MS: 0,
  nativeWorkspaceColumnsSupportedFor: () => false,
}));
vi.mock("../../../lib/layout", () => ({ deriveLayout: () => ({ usesSplitView: false }) }));
vi.mock("../../../connection/catalog", () => ({
  environmentCatalog: { catalogValueAtom: { isReady: false } },
}));
vi.mock("../../../state/presentation", () => ({ environmentPresentations: {} }));
vi.mock("../../../state/atom-registry", () => ({
  appAtomRegistry: { get: (atom: unknown) => atom },
}));
vi.mock("../../../state/threads", () => ({
  environmentThreadShells: {},
  startOpeningEnvironmentThread: vi.fn(),
  threadEnvironment: { snapshotAtom: () => undefined },
}));

import { currentWorkspaceSelections, launchWorkspaceURL, recordWorkspaceSelections } from "./workspace-selection-store";

it("reopens the page a phone left, not an older chat", async () => {
  const url = await launchWorkspaceURL();
  expect(url).not.toBeNull();
  const state = getStateFromPath(url!.replace(/^t3code-dev:\/\//, ""), {
    screens: { SettingsProviderAccounts: "settings/provider-accounts" },
  });
  expect(state?.routes.at(-1)).toMatchObject({ name: "SettingsProviderAccounts" });
  expect(url).not.toContain("thread-left-behind");
});

it("stores home so the next launch does not restore an older page", () => {
  recordWorkspaceSelections(
    {
      key: "root",
      index: 0,
      routeNames: ["Home"],
      routes: [{ key: "home", name: "Home" }],
      stale: false,
      type: "stack",
    },
    "/home",
  );
  expect(currentWorkspaceSelections().resumePath).toBe("/home");
});
