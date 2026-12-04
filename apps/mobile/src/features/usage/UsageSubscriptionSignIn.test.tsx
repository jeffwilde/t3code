import { EnvironmentId, ProviderInstanceId, type ServerProvider } from "@t3tools/contracts";
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vite-plus/test";

const navigate = vi.hoisted(() => vi.fn());
const presentations = vi.hoisted(() => {
  (globalThis as { __DEV__?: boolean }).__DEV__ = false;
  return { current: new Map() };
});

function renderValue(value: unknown): string {
  if (value == null) return "";
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
    return String(value);
  }
  if (Array.isArray(value)) return value.map(renderValue).join("");
  if (typeof value === "object") {
    return Object.values(value).map(renderValue).join(" ");
  }
  return String(value);
}

function renderTree(tree: unknown, vars: unknown): string {
  if (typeof tree === "string") return tree;
  if (!Array.isArray(tree)) return renderValue(tree);
  const variables =
    vars !== null && typeof vars === "object" ? (vars as Record<string, unknown>) : {};
  return tree
    .map((part) => {
      if (typeof part === "string") return part;
      if (Array.isArray(part) && part.length === 1 && typeof part[0] === "string") {
        return renderValue(variables[part[0]]);
      }
      return renderTree(part, vars);
    })
    .join("");
}

function format(strings: unknown, ...values: unknown[]) {
  if (strings !== null && typeof strings === "object" && "$_tree" in strings) {
    return renderTree((strings as { $_tree: unknown }).$_tree, values[0]);
  }
  if (typeof strings === "string") {
    return values.length === 0 ? strings : `${strings}${values.map(renderValue).join("")}`;
  }
  if (!Array.isArray(strings)) return renderValue(strings);
  let text = "";
  strings.forEach((part, index) => {
    text += renderValue(part);
    if (index < values.length) text += renderValue(values[index]);
  });
  return text;
}

vi.mock("./SubscriptionRoutes", () => ({
  accountsWithRoutes: () => [],
  cardRouteIds: () => new Set(),
  SubscriptionRouteLines: () => null,
}));
vi.mock("gt-react-native", () => ({
  msg: (value: unknown) => value,
  plural: () => "",
  part: (value: unknown) => value,
  useMessages: () => (value: unknown) => String(value),
  useGT: () => format,
  T: ({ children }: { children?: ReactNode }) => children,
  Var: ({ children }: { children?: ReactNode }) => children,
}));
vi.mock("react-native", () => ({
  View: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  Text: ({ children }: { children?: ReactNode }) => <span>{children}</span>,
  Pressable: ({
    children,
    onPress,
    accessibilityLabel,
  }: {
    children?: ReactNode;
    onPress?: () => void;
    accessibilityLabel?: string;
  }) => (
    <button aria-label={accessibilityLabel} onClick={onPress}>
      {children}
    </button>
  ),
}));
vi.mock("@react-navigation/native", () => ({
  useNavigation: () => ({ navigate }),
}));
vi.mock("../home/home-route-visibility", () => ({
  useAtomValueWhileVisible: () => presentations.current,
}));
vi.mock("./usageProviders", () => ({
  usageProviderKind: () => "codex",
  useProviderColors: () => ({ codex: "#000" }),
}));
vi.mock("../../components/ProviderIcon", () => ({ ProviderIcon: () => null }));
vi.mock("../../components/ui/AppSymbol", () => ({ SymbolView: () => null }));
vi.mock("../../components/ui/AppText", () => ({
  AppText: ({ children }: { children?: ReactNode }) => <span>{children}</span>,
}));
vi.mock("../../lib/openExternalUrl", () => ({ tryOpenExternalUrl: vi.fn() }));
vi.mock("expo", () => ({}));
vi.mock("../../components/ui/ScreenScrollView", () => ({
  ScreenScrollView: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
}));
vi.mock("react-native-svg", () => ({
  Defs: () => null,
  Path: () => null,
  Pattern: () => null,
  Rect: () => null,
  Svg: () => null,
}));
vi.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 0, left: 0 }),
}));
vi.mock("../settings/components/SettingsScreen", () => ({
  SettingsScreen: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
}));
vi.mock("../../state/presentation", () => ({
  environmentPresentations: { presentationsWithProvidersAtom: { kind: "presentations" } },
}));
vi.mock("./UsageLimitsSection", () => ({
  refillLabel: () => "",
  ResetCredits: () => null,
  resetLabels: () => null,
}));
vi.mock("../../lib/clock", () => ({ useNowMinuteMs: () => 0 }));

import { UsageLimitsSection } from "./UsageLimitsPooled.tsx";

const environmentId = EnvironmentId.make("nix-host");

function codexProvider(): ServerProvider {
  return {
    instanceId: ProviderInstanceId.make("codex-native"),
    driver: "codex",
    displayName: "Codex",
    enabled: true,
    installed: true,
    version: null,
    status: "ready",
    auth: { status: "unauthenticated" },
    checkedAt: "2026-12-03T00:00:00.000Z",
    models: [],
    slashCommands: [],
    skills: [],
    setup: { canAuthenticate: true, canInstall: false },
  };
}

describe("Usage subscription sign-in", () => {
  it("starts from a missing host and opens provider accounts", async () => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    presentations.current = new Map([
      [
        environmentId,
        {
          entry: { target: { label: "Nix host" } },
          serverConfig: { providers: [codexProvider()], usageLimitSources: [] },
        },
      ],
    ]);
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    await act(async () => {
      root.render(
        <UsageLimitsSection
          now={Date.parse("2026-12-03T00:00:00.000Z")}
          failedLabels={[]}
          selectedEnvironmentIds={null}
        />,
      );
    });
    const button = container.querySelector("button");
    expect(button?.textContent).toContain("Sign in to Codex");
    expect(container.textContent).toContain("Nix host");
    button?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(navigate).toHaveBeenCalledWith("SettingsProviderAccounts");
    await act(async () => {
      root.unmount();
    });
    container.remove();
  });
});
