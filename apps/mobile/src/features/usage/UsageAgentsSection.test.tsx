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
  AppText: ({ children, onPress }: { children?: ReactNode; onPress?: () => void }) =>
    onPress ? <a onClick={onPress}>{children}</a> : <span>{children}</span>,
}));
vi.mock("../../state/presentation", () => ({
  environmentPresentations: { presentationsWithProvidersAtom: { kind: "presentations" } },
}));

import { UsageLimitsSection } from "./UsageAgentsSection.tsx";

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

async function render() {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  await act(async () => {
    root.render(
      <UsageLimitsSection
        now={Date.parse("2026-12-05T03:00:00.000Z")}
        selectedEnvironmentIds={null}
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
  it("asks for a sign-in on the agent's line and opens the agent page, with no card", async () => {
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
    expect(container.textContent).toContain("Sign in to see usage");
    expect(container.textContent).not.toContain("Sign in to Codex");
    expect(container.textContent).not.toContain("Included allowance and an API key");
    expect(container.textContent).not.toContain("apex");
    container.querySelector("a")?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(navigate).toHaveBeenCalledWith("SettingsAgentDetail", { agentKey: "codex-native" });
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
    expect(text).toContain("Top-up credits");
    expect(text).toContain("191,920 credits left");
    expect(text).not.toContain("191920.13");
    expect(text).not.toContain("apex");
    expect(text).not.toContain("JE");
    await unmount();
  });
});
