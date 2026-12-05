// @effect-diagnostics nodeBuiltinImport:off - the golden usage is read as plain JSON.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import {
  EnvironmentId,
  ProviderDriverKind,
  ProviderInstanceId,
  type ServerProvider,
} from "@t3tools/contracts";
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
  View: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  Text: ({ children }: { children?: ReactNode }) => <span>{children}</span>,
  Pressable: ({ children, onPress }: { children?: ReactNode; onPress?: () => void }) => (
    <button onClick={onPress}>{children}</button>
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
  }: {
    children?: ReactNode;
    onPress?: () => void;
    numberOfLines?: number;
  }) =>
    onPress ? (
      <a onClick={onPress}>{children}</a>
    ) : (
      <span data-lines={numberOfLines}>{children}</span>
    ),
}));
vi.mock("../../state/presentation", () => ({
  environmentPresentations: { presentationsWithProvidersAtom: { kind: "presentations" } },
}));

import type { WeekUsage } from "@t3tools/client-runtime/usage";

import { tableColumns, UsageLimitsSection } from "./UsageAgentsSection.tsx";

const environmentId = EnvironmentId.make("nix-host");

function codexProvider(): ServerProvider {
  return {
    instanceId: ProviderInstanceId.make("codex-native"),
    driver: ProviderDriverKind.make("codex"),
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

async function render(
  props: { readonly wide?: boolean; readonly week?: ReadonlyMap<string, WeekUsage> } = {},
) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  await act(async () => {
    root.render(
      <UsageLimitsSection
        now={Date.parse("2026-12-05T03:00:00.000Z")}
        selectedEnvironmentIds={null}
        {...props}
      />,
    );
  });
  return {
    container,
    unmount: async () => {
      await act(async () => root.unmount());
      container.remove();
    },
  };
}

describe("Usage", () => {
  // apex's real `account/rateLimits/read`, through the server (codexUsageGolden.test.ts).
  it("renders apex's real Codex answer: included API usage in dollars, and free resets", async () => {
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
          serverConfig: {
            providers: [
              {
                ...codexProvider(),
                auth: { status: "authenticated", email: "jeff@example.com" },
                usageLimits: golden,
              },
            ],
            usageLimitSources: [],
          },
        },
      ],
    ]);
    const { container, unmount } = await render();
    const text = container.textContent ?? "";
    expect(text).toContain("Codex");
    expect(text).toContain("Weekly");
    expect(text).toContain("9% left");
    expect(text).toContain("API usage included with plan");
    expect(text).toContain("$191,920.13 left");
    expect(text).toContain("Used at standard API rates. Doesn't reset.");
    expect(text).toContain("Free limit resets");
    expect(text).toContain("2 available");
    expect(text).toContain("Each refills the weekly limit once. Expire Dec 12 and Dec 26.");
    expect(text).not.toContain("credits");
    expect(text).not.toContain("API credit");
    await unmount();
  });

  it("says Not signed in, with a Sign in link that starts the sign-in on the agent page", async () => {
    presentations.current = new Map([
      [
        environmentId,
        {
          entry: { target: { label: "apex" } },
          serverConfig: { providers: [codexProvider()], usageLimitSources: [] },
        },
      ],
    ]);
    const { container, unmount } = await render();
    expect(container.textContent).toContain("Not signed in");
    expect(container.textContent).toContain("Sign in");
    expect(container.textContent).not.toContain("Sign in to see usage");
    expect(container.textContent).not.toContain("Sign in to Codex");
    expect(container.textContent).not.toContain("Included allowance and an API key");
    expect(container.textContent).not.toContain("apex");
    container.querySelector("a")?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(navigate).toHaveBeenCalledWith("SettingsAgentDetail", {
      agentKey: "codex-native",
      signIn: true,
    });
    await unmount();
  });

  it("writes the numbers the spec's way and never names identical hosts", async () => {
    const signedIn: ServerProvider = {
      ...codexProvider(),
      auth: { status: "authenticated", email: "jeff@example.com" },
      usageLimits: {
        checkedAt: "2026-12-05T02:59:00.000Z",
        windows: [
          {
            id: "secondary",
            kind: "weekly",
            label: "Weekly",
            usedPercent: 69,
            windowDurationMins: 10080,
            resetsAt: "2026-12-10T07:00:00.000Z",
          },
          {
            id: "codex-credits",
            kind: "monthly",
            label: "ChatGPT top-up credits",
            usedPercent: 0,
            meter: "amount",
            remainingAmount: "191920.1341132500 credits",
          },
        ],
      },
    };
    presentations.current = new Map([
      [
        environmentId,
        {
          entry: { target: { label: "apex" } },
          serverConfig: { providers: [signedIn], usageLimitSources: [] },
        },
      ],
    ]);
    const { container, unmount } = await render();
    const text = container.textContent ?? "";
    expect(text).toContain("Weekly");
    expect(text).toContain("31% left");
    expect(text).toContain("Resets in 5d 4h");
    // `credits.balance` is dollars of API usage the plan includes (an older host still words it
    // as credits): it reads as money, never "credits", and never resets.
    expect(text).toContain("API usage included with plan");
    expect(text).toContain("$191,920.13 left");
    expect(text).toContain("Used at standard API rates. Doesn't reset.");
    expect(text).not.toContain("credits");
    expect(text).not.toContain("Top-up");
    // 69% used in 44 of 168 hours: it runs out about 19h 46m from now, long before the reset.
    expect(text).toContain("Runs out in about 19h 46m, 4d 8h before reset");
    expect(text).not.toContain("pace");
    expect(text).not.toContain("191920.1341132500");
    expect(text).not.toContain("apex");
    expect(text).not.toContain("JE");
    await unmount();
  });

  it("shows this week for agents with no plan limit, and names them once at the end", async () => {
    const agent = (driver: string, label: string): ServerProvider => ({
      ...codexProvider(),
      instanceId: ProviderInstanceId.make(driver),
      driver: ProviderDriverKind.make(driver),
      displayName: label,
      auth: { status: "authenticated" },
    });
    presentations.current = new Map([
      [
        environmentId,
        {
          entry: { target: { label: "apex" } },
          serverConfig: {
            providers: [agent("opencode", "OpenCode"), agent("pi", "Pi")],
            usageLimitSources: [],
          },
        },
      ],
    ]);
    const { container, unmount } = await render({
      week: new Map([["opencode", { totalTokens: 4_200_000, costUsd: 12.4 }]]),
    });
    const text = container.textContent ?? "";
    expect(text).toContain("This week");
    expect(text).toContain("4.2M tokens · $12.40");
    expect(text).toContain("No use this week");
    expect(text).toContain("OpenCode and Pi don't report a plan limit.");
    expect(text).not.toContain("doesn't report it");
    expect(text).not.toContain("Plan allowance");
    await unmount();
  });

  // rc 2.9.5 on a 1080x2400 phone: "Resets in 4d 13h   Runs out in about 4h 22m, 4d 9h bef…".
  it("never cuts the forecast: its own line on a phone card and in the Fold table", async () => {
    const weekly = (usedPercent: number): ServerProvider => ({
      ...codexProvider(),
      auth: { status: "authenticated", email: "jeff@example.com" },
      usageLimits: {
        checkedAt: "2026-12-05T02:59:00.000Z",
        windows: [
          {
            id: "primary",
            routeId: "plan",
            kind: "weekly",
            label: "Weekly",
            usedPercent,
            windowDurationMins: 10080,
            resetsAt: "2026-12-09T16:00:00.000Z",
          },
        ],
      },
    });
    presentations.current = new Map([
      [
        environmentId,
        {
          entry: { target: { label: "apex" } },
          serverConfig: { providers: [weekly(92)], usageLimitSources: [] },
        },
      ],
    ]);
    for (const wide of [false, true]) {
      const screen = await render({ wide });
      const spans = [...screen.container.querySelectorAll("span")];
      const forecast = spans.find((span) => span.textContent?.startsWith("Runs out in about"));
      const resets = spans.find((span) => span.textContent?.startsWith("Resets in"));
      expect(forecast?.textContent).toMatch(/^Runs out in about .+ before reset$/);
      // Its own element, with no line limit to cut it, apart from the reset time.
      expect(forecast?.getAttribute("data-lines")).toBeNull();
      expect(forecast).not.toBe(resets);
      expect(resets?.textContent).not.toContain("Runs out");
      await screen.unmount();
    }
  });

  it("lays every limit out as one table on a wide screen, and cards on a phone", async () => {
    presentations.current = new Map([
      [
        environmentId,
        {
          entry: { target: { label: "apex" } },
          serverConfig: { providers: [codexProvider()], usageLimitSources: [] },
        },
      ],
    ]);
    const wide = await render({ wide: true });
    // The jsdom card has no width, so it lays out as on an unfolded Fold: the forecast is the
    // row's second line rather than a column.
    for (const column of ["Agent", "Limit", "Left", "Resets"])
      expect(wide.container.textContent).toContain(column);
    await wide.unmount();
    const phone = await render();
    expect(phone.container.textContent).not.toContain("Forecast");
    await phone.unmount();
    // Fold unfolded (1812px at 420dpi) is about 690dp: the table, with a 120dp bar; 240dp from
    // 840dp. A 1080px phone (about 411dp) gets cards.
    // An unfolded Fold's card (about 540dp): the bar goes under the amount, everything fits.
    const fold = tableColumns(541);
    expect(fold.roomy).toBe(false);
    expect(fold.agent + fold.limit + fold.left + fold.resets + fold.gap * 3).toBeLessThanOrEqual(
      541,
    );
    // A large tablet: every column in its place, the bar 240dp.
    const tablet = tableColumns(1100);
    expect(tablet.roomy).toBe(true);
    expect(tablet.bar).toBe(240);
  });
});
