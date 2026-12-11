// @effect-diagnostics nodeBuiltinImport:off - the golden usage is read as plain JSON.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import {
  EnvironmentId,
  ProviderDriverKind,
  ProviderInstanceId,
  type ServerProvider,
} from "@t3tools/contracts";
import { act, useEffect, useRef, type ReactNode } from "react";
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

vi.mock("gt-react-native", () => ({
  msg: (value: unknown) => value,
  plural: () => "",
  part: (value: unknown) => value,
  useMessages: () => (value: unknown) => String(value),
  useGT: () => format,
  useLocale: () => "en-US",
  T: ({ children }: { children?: ReactNode }) => children,
  Var: ({ children }: { children?: ReactNode }) => children,
}));
vi.mock("react-native", () => ({
  View: ({
    children,
    testID,
    onLayout,
  }: {
    children?: ReactNode;
    testID?: string;
    onLayout?: (event: { nativeEvent: { layout: { width: number; height: number } } }) => void;
  }) => {
    const fired = useRef(false);
    useEffect(() => {
      if (fired.current || !onLayout) return;
      fired.current = true;
      onLayout({ nativeEvent: { layout: { width: 320, height: 28 } } });
    }, [onLayout]);
    return <div data-testid={testID}>{children}</div>;
  },
  Text: ({ children, testID }: { children?: ReactNode; testID?: string }) => (
    <span data-testid={testID}>{children}</span>
  ),
  Pressable: ({
    children,
    onPress,
    testID,
  }: {
    children?: ReactNode;
    onPress?: () => void;
    testID?: string;
  }) => (
    <button data-testid={testID} onClick={onPress}>
      {children}
    </button>
  ),
  useWindowDimensions: () => ({ width: 690, height: 830, fontScale: 1, scale: 2.625 }),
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
vi.mock("../../native/v5-workspace-context", async () => ({
  NativeWorkspaceTabActivityContext: (await import("react")).createContext(null),
}));
vi.mock("../../components/ProviderIcon", () => ({ ProviderIcon: () => null }));
vi.mock("../../components/ui/AppSymbol", () => ({ SymbolView: () => null }));
vi.mock("../../components/ui/AppText", () => ({
  AppText: ({
    children,
    onPress,
    numberOfLines,
    testID,
  }: {
    children?: ReactNode;
    onPress?: () => void;
    numberOfLines?: number;
    testID?: string;
  }) =>
    onPress ? (
      <a data-testid={testID} onClick={onPress}>
        {children}
      </a>
    ) : (
      <span data-testid={testID} data-lines={numberOfLines}>
        {children}
      </span>
    ),
}));

vi.mock("../../state/presentation", () => ({
  environmentPresentations: { presentationsWithProvidersAtom: { kind: "presentations" } },
}));
vi.mock("react-native-svg", () => {
  const Box = ({ children }: { children?: ReactNode }) => <span>{children}</span>;
  return { Defs: Box, Path: Box, Pattern: Box, Rect: Box, Svg: Box };
});
vi.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ bottom: 0 }) }));
vi.mock("../../components/ui/ScreenScrollView", () => ({
  ScreenScrollView: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
}));
vi.mock("../settings/components/SettingsScreen", () => ({
  SettingsScreen: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
}));
vi.mock("../../lib/openExternalUrl", () => ({ tryOpenExternalUrl: vi.fn() }));
vi.mock("../../lib/clock", () => ({
  useNowMinuteMs: () => Date.parse("2026-12-05T12:00:00.000Z"),
}));
vi.mock("./UsageLimitsSection", () => ({
  refillLabel: () => "",
  resetLabels: () => null,
  ResetCredits: () => null,
}));
vi.mock("@effect/atom-react", () => ({ useAtomValue: () => presentations.current }));

import { UsageLimitsSection } from "./UsageLimitsPooled.tsx";

const environmentId = EnvironmentId.make("apex");

const provider = (driver: string, usageLimits?: ServerProvider["usageLimits"]): ServerProvider => ({
  instanceId: ProviderInstanceId.make(driver),
  driver: ProviderDriverKind.make(driver),
  enabled: true,
  installed: true,
  version: null,
  status: "ready",
  auth: { status: "authenticated", email: "jeff@example.com" },
  checkedAt: "2026-12-05T12:00:00.000Z",
  models: [],
  slashCommands: [],
  skills: [],
  ...(usageLimits ? { usageLimits } : {}),
});

async function render(wide = false) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  await act(async () => {
    root.render(
      <UsageLimitsSection
        now={Date.parse("2026-12-05T12:00:00.000Z")}
        selectedEnvironmentIds={null}
        wide={wide}
      />,
    );
  });
  return {
    text: container.textContent ?? "",
    container,
    unmount: async () => {
      await act(async () => root.unmount());
      container.remove();
    },
  };
}

describe("Limits", () => {
  it("shows the API credit with its own balance and expiry, not the plan's banked resets", async () => {
    presentations.current = new Map([
      [
        environmentId,
        {
          entry: { target: { label: "apex" } },
          serverConfig: {
            providers: [
              provider("codex", {
                checkedAt: "2026-12-05T12:00:00.000Z",
                windows: [
                  {
                    id: "primary",
                    kind: "weekly",
                    label: "Weekly",
                    usedPercent: 9,
                    resetsAt: "2026-12-12T12:00:00.000Z",
                    windowDurationMins: 10080,
                    routeId: "plan",
                  },
                  {
                    id: "included-api",
                    routeId: "included-api",
                    kind: "monthly",
                    label: "API credit balance",
                    usedPercent: 0,
                    meter: "amount",
                    remainingAmount: 500,
                    allowanceAmount: 500,
                    currency: "USD",
                    resetsAt: "2026-12-30T00:00:00.000Z",
                    windowDurationMins: 43200,
                  },
                ],
                resetCredits: {
                  availableCount: 1,
                  nextExpiresAt: "2026-12-26T05:50:42.000Z",
                  expiresAt: ["2026-12-26T05:50:42.000Z"],
                },
              }),
            ],
            usageLimitSources: [],
          },
        },
      ],
    ]);
    const { container, text, unmount } = await render(false);
    const cards = [...container.querySelectorAll('[data-testid="limit-window"]')].map(
      (card) => card.textContent ?? "",
    );
    const credit = cards.find((card) => card.includes("API credit balance"));
    expect(credit).toBeDefined();
    expect(credit).toContain("$500");
    expect(credit).toContain("Credit expires Dec 30");
    expect(credit).not.toContain("Full limit resets");
    expect(credit).not.toContain("reset credit");
    // The plan's own card keeps its banked reset.
    expect(text).toContain("Full limit resets: 1, expires Dec 26");
    await unmount();
  });

  // apex's real `account/rateLimits/read`, through the server (codexUsageGolden.test.ts).
  it("renders apex's real Codex answer as the Codex app does: weekly, resets, credits", async () => {
    const golden = JSON.parse(
      NodeFS.readFileSync(
        NodePath.join(
          import.meta.dirname,
          "../../../../../packages/shared/src/fixtures/codex-usage-limits-apex-2026-12-05.golden.json",
        ),
        "utf8",
      ),
    );
    presentations.current = new Map([
      [
        environmentId,
        {
          entry: { target: { label: "apex" } },
          serverConfig: { providers: [provider("codex", golden)], usageLimitSources: [] },
        },
      ],
    ]);
    for (const wide of [false, true]) {
      const { text, unmount } = await render(wide);
      expect(text).toContain("Codex");
      expect(text).toContain("Weekly");
      expect(text).toContain("9%");
      expect(text).toContain("Full limit resets: 2, expires Dec 12");
      expect(text).toContain("191,920 credits");
      expect(text).toContain("Credits extend usage beyond your plan limits.");
      expect(text).not.toContain("$");
      expect(text).not.toContain("Doesn't reset");
      for (const filler of [
        "API usage included",
        "standard API rates",
        "Billing",
        "ways to pay",
        "This week",
        "No use this week",
        "Mistral AI Studio API key",
        "Forecast",
      ]) {
        expect(text).not.toContain(filler);
      }
      await unmount();
    }
  });

  it("names each agent in the fixed order, with no week rows, footnote or warnings", async () => {
    const weekly = (usedPercent: number): ServerProvider["usageLimits"] => ({
      checkedAt: "2026-12-05T12:00:00.000Z",
      windows: [
        {
          id: "weekly",
          routeId: "plan",
          kind: "weekly",
          label: "Weekly",
          usedPercent,
          windowDurationMins: 10080,
          resetsAt: "2026-12-09T12:00:00.000Z",
        },
      ],
    });
    presentations.current = new Map([
      [
        environmentId,
        {
          entry: { target: { label: "apex" } },
          serverConfig: {
            providers: [provider("grok", weekly(24)), provider("codex", weekly(7)), provider("pi")],
            usageLimitSources: [],
          },
        },
      ],
    ]);
    const { text, unmount } = await render();
    expect(text.indexOf("Codex")).toBeLessThan(text.indexOf("Grok Build"));
    expect(text).not.toMatch(/\bgrok\b/);
    expect(text).not.toContain("This week");
    expect(text).not.toContain("No use this week");
    expect(text).not.toContain("report a plan limit");
    expect(text).not.toContain("Studio API key");
    await unmount();
  });

  it("asks for a full Claude login when no host can read plan limits", async () => {
    const unread = {
      checkedAt: "2026-12-09T21:42:55.000Z",
      windows: [],
      unavailable: {
        reason: "unsupported" as const,
        message: "Plan limits are read by a host signed in with the full Claude login.",
      },
    };
    const readable = {
      checkedAt: "2026-12-09T21:42:55.000Z",
      windows: [
        {
          id: "seven_day",
          label: "Weekly",
          kind: "weekly" as const,
          usedPercent: 83,
        },
      ],
    };
    const claude = (label: string, os: string, limits: ServerProvider["usageLimits"]) =>
      [
        EnvironmentId.make(label),
        {
          entry: { target: { label } },
          connection: { phase: "connected" },
          serverConfig: {
            environment: { platform: { os } },
            providers: [provider("claudeAgent", limits)],
          },
        },
      ] as const;
    presentations.current = new Map([
      claude("p1", "linux", unread),
      claude("apex", "linux", unread),
      claude("mack", "darwin", unread),
      claude("macked", "darwin", unread),
    ]);
    navigate.mockClear();
    const none = await render();
    expect(none.text).toContain(
      "Claude plan limits need one host signed in with the full Claude login.",
    );
    expect(none.text).toContain("Sign in");
    const button = none.container.querySelector("button");
    await act(async () => {
      button?.click();
    });
    expect(navigate).toHaveBeenCalledWith("SettingsAgentDetail", {
      agentKey: "claudeAgent",
      signIn: true,
      methodId: "claude-host-login",
      environmentId: EnvironmentId.make("apex"),
    });
    await none.unmount();

    presentations.current = new Map([
      claude("p1", "linux", unread),
      claude("apex", "linux", readable),
      claude("mack", "darwin", unread),
      claude("macked", "darwin", unread),
    ]);
    const one = await render();
    expect(one.text).toContain("Weekly");
    expect(one.text).not.toContain("Claude plan limits need one host signed in");
    await one.unmount();
  });

  it("gives a Weekly card the stable limit test ids, in order", async () => {
    presentations.current = new Map([
      [
        environmentId,
        {
          entry: { target: { label: "apex" } },
          serverConfig: {
            providers: [
              provider("codex", {
                checkedAt: "2026-12-05T12:00:00.000Z",
                windows: [
                  {
                    id: "weekly",
                    routeId: "plan",
                    kind: "weekly",
                    label: "Weekly",
                    usedPercent: 17,
                    windowDurationMins: 10080,
                    resetsAt: "2026-12-09T12:00:00.000Z",
                  },
                ],
              }),
            ],
            usageLimitSources: [],
          },
        },
      ],
    ]);
    const { container, unmount } = await render(false);
    const card = [...container.querySelectorAll("[data-testid='limit-window']")].find((node) =>
      node.textContent?.includes("Weekly"),
    );
    const ids = [...(card?.querySelectorAll("[data-testid]") ?? [])].map((node) =>
      node.getAttribute("data-testid"),
    );
    expect(ids).toEqual([
      "limit-figure",
      "limit-unit",
      "limit-pace",
      "limit-bar",
      "limit-pace-marker",
      "limit-account",
      "limit-percent",
      "limit-reset",
    ]);
    await unmount();
  });
});
