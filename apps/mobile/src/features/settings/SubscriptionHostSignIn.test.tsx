import {
  EnvironmentId,
  ProviderDriverKind,
  ProviderInstanceId,
  type ProviderAuthState,
  type ServerProvider,
} from "@t3tools/contracts";
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

const mocks = vi.hoisted(() => ({
  nativeTerminal: false,
  fleet: false,
  terminal: null as null | { buffer: string; onInput: (data: string) => void },
  inputs: [] as string[],
  providers: new Map<string, ServerProvider[]>(),
  auth: new Map<string, ProviderAuthState>(),
  commands: {
    start: vi.fn(async () => ({ _tag: "Success" as const, value: { flowId: "flow-1" } })),
    respond: vi.fn(async () => ({ _tag: "Success" as const })),
    complete: vi.fn(async () => ({ _tag: "Success" as const })),
    cancel: vi.fn(async () => ({ _tag: "Success" as const })),
    logout: vi.fn(async () => ({ _tag: "Success" as const })),
    remove: vi.fn(async () => ({ _tag: "Success" as const })),
    mutate: vi.fn(async () => ({ _tag: "Success" as const })),
    refresh: vi.fn(async () => ({ _tag: "Success" as const })),
    update: vi.fn(async () => ({ _tag: "Success" as const })),
  },
  targets: [] as unknown[],
  fleetSignIn: null as unknown,
  fleetCoordinator: null as unknown,
  fleetView: null as unknown,
  startOperation: vi.fn(async (..._args: unknown[]): Promise<string | false> => "share-1"),
  navigate: vi.fn(),
}));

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

/** Tagged templates, lowered calls, and `{ $_hash, $_tree }` messages. */
function format(strings: unknown, ...values: unknown[]): unknown {
  // `gt({ context })` returns the tag itself.
  if (
    strings !== null &&
    typeof strings === "object" &&
    !Array.isArray(strings) &&
    !("$_tree" in strings) &&
    "context" in strings
  ) {
    return format;
  }
  if (strings !== null && typeof strings === "object" && "$_tree" in strings) {
    return renderTree(strings.$_tree, values[0]);
  }
  if (typeof strings === "string") {
    return values.length === 0 ? strings : `${strings}${values.map(renderValue).join("")}`;
  }
  if (!Array.isArray(strings)) return renderValue(strings);
  const parts = strings as readonly unknown[];
  let text = "";
  parts.forEach((part, index) => {
    text += renderValue(part);
    if (index < values.length) text += renderValue(values[index]);
  });
  return text;
}

vi.mock("./AgentRoutesSection", () => ({ AgentBillingSection: () => null }));
vi.mock("gt-react-native", async (importOriginal) => {
  const actual = await importOriginal<typeof import("gt-react-native")>();
  return {
    useGT: () => format,
    useLocale: () => "en",
    // The client-runtime copy reads its English source.
    useMessages: () => actual.mFallback,
    plural: (_values: unknown, branches: Record<string, unknown>) => branches.other,
    part: format,
    T: ({ children }: { children?: ReactNode }) => children,
    Var: ({ children }: { children?: ReactNode }) => children,
  };
});
vi.mock("react-native", () => ({
  View: ({
    children,
    accessibilityLabel,
  }: {
    children?: ReactNode;
    accessibilityLabel?: string;
  }) => <div aria-label={accessibilityLabel}>{children}</div>,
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
  TextInput: (props: {
    accessibilityLabel?: string;
    value?: string;
    onChangeText?: (value: string) => void;
  }) => {
    mocks.inputs.push(props.accessibilityLabel ?? "input");
    return (
      <input
        aria-label={props.accessibilityLabel}
        value={props.value ?? ""}
        onChange={(event) => props.onChangeText?.(event.target.value)}
      />
    );
  },
  useWindowDimensions: () => ({ fontScale: 1, width: 390, height: 800 }),
}));
vi.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ bottom: 0 }),
}));
vi.mock("@effect/atom-react", () => ({
  useAtomValue: (atom: { kind?: string }) => (atom.kind === "permission" ? true : mocks.providers),
}));
vi.mock("../../state/presentation", () => ({
  environmentPresentations: { providersByEnvironmentAtom: { kind: "providers" } },
}));
vi.mock("../../state/query", () => ({
  useEnvironmentQuery: (target: { input: { instanceId?: unknown } } | null) => ({
    data:
      target?.input.instanceId === undefined
        ? null
        : (mocks.auth.get(String(target.input.instanceId)) ?? null),
    error: null,
    refresh: () => {},
  }),
}));
vi.mock("../../state/server", () => ({
  serverEnvironment: {
    providerAuthState: (target: unknown) => target,
    startProviderAuth: { name: "start" },
    respondProviderAuth: { name: "respond" },
    completeProviderAuth: { name: "complete" },
    cancelProviderAuth: { name: "cancel" },
    logoutProviderAuth: { name: "logout" },
    mutateProviderInstance: { name: "mutate" },
    refreshProviders: { name: "refresh" },
    updateProvider: { name: "update" },
    fleetOperationState: (target: unknown) => target,
    removeProviderAuthMethod: {
      name: "remove",
      permissionAtom: () => ({ kind: "permission" }),
    },
  },
}));
vi.mock("../../state/use-atom-command", () => ({
  useAtomCommand: (command: { name: keyof typeof mocks.commands }) => mocks.commands[command.name],
}));
vi.mock("../../state/session", () => ({
  useEnvironmentsWithScope: () => new Set(["nix-host", "managed-host"]),
}));
vi.mock("../../lib/openExternalUrl", () => ({ tryOpenExternalUrl: vi.fn(async () => true) }));
vi.mock("../connection/fleetBuild", () => ({ isFleetBuild: () => mocks.fleet }));
vi.mock("../connection/RepairActions", () => ({ RepairActions: () => null }));
vi.mock("../../components/ui/Dialog", () => ({ alert: vi.fn() }));
vi.mock("../../components/ui/AppActivityIndicator", () => ({ AppActivityIndicator: () => null }));
vi.mock("../../components/ui/Menu", () => ({
  Menu: ({ children }: { children?: ReactNode }) => children,
}));
vi.mock("../../components/ui/ControlPill", () => ({
  ControlPill: ({
    label,
    accessibilityLabel,
    disabled,
    onPress,
  }: {
    label?: string;
    accessibilityLabel?: string;
    disabled?: boolean;
    onPress?: () => void;
  }) => (
    <button aria-label={accessibilityLabel ?? label} disabled={disabled} onClick={onPress}>
      {label}
    </button>
  ),
}));
vi.mock("../../components/ui/ListActionRow", () => ({
  ListActionRow: ({
    label,
    description,
    disabled,
    onPress,
  }: {
    label: string;
    description?: string;
    disabled?: boolean;
    onPress?: () => void;
  }) => (
    <button aria-label={label} disabled={disabled} onClick={onPress}>
      {label}
      {description ? <span>{description}</span> : null}
    </button>
  ),
}));
vi.mock("../../components/ui/ScreenScrollView", () => ({
  ScreenScrollView: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
}));
vi.mock("../../components/ui/AppText", () => ({
  AppText: ({ children }: { children?: ReactNode }) => <span>{children}</span>,
  AppTextInput: (props: {
    accessibilityLabel?: string;
    placeholder?: string;
    value?: string;
    editable?: boolean;
    onChangeText?: (value: string) => void;
  }) => (
    <input
      aria-label={props.accessibilityLabel}
      placeholder={props.placeholder}
      value={props.value ?? ""}
      disabled={props.editable === false}
      onChange={(event) => props.onChangeText?.(event.target.value)}
    />
  ),
}));
vi.mock("./components/SettingsScreen", () => ({
  SettingsScreen: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
}));
vi.mock("./components/SettingsSection", () => ({
  SettingsSection: ({ children }: { children?: ReactNode }) => <section>{children}</section>,
}));
vi.mock("./components/SettingsEnvironmentFilterHeader", () => ({
  useSettingsEnvironmentMenu: () => ({
    title: "Filter",
    icon: "line.3.horizontal.decrease",
    items: [],
  }),
}));
vi.mock("./settings-environment-filter", () => ({
  useSettingsEnvironmentFilter: () => ({
    selectedTargets: mocks.targets,
    availableTargets: mocks.targets,
  }),
}));
vi.mock("./ClaudeAccounts", () => ({
  AddClaudeAccount: () => null,
  ClaudeAccount: () => null,
}));
vi.mock("./SubscriptionSignInSheet", () => ({ SubscriptionSignInSheet: () => null }));
vi.mock("./UsageAccessSection", () => ({ AgentUsageSection: () => null }));
vi.mock("@react-navigation/native", () => ({
  useNavigation: () => ({ navigate: mocks.navigate, setParams: () => {} }),
}));
vi.mock("../../components/ProviderIcon", () => ({ ProviderIcon: () => null }));
vi.mock("../../lib/copyTextWithHaptic", () => ({ copyTextWithHaptic: vi.fn() }));
vi.mock("../../components/ui/RefreshControl", () => ({ RefreshControl: () => null }));
vi.mock("../../components/ui/ListRowLayout", () => ({
  ListRowLayout: ({
    label,
    description,
    accessory,
  }: {
    label: string;
    description?: string;
    accessory?: ReactNode;
  }) => (
    <div data-row-label={label}>
      <span>{label}</span>
      {description ? <span>{description}</span> : null}
      {accessory}
    </div>
  ),
}));
vi.mock("./FleetAttentionSection", () => ({ FleetAttentionSection: () => null }));
vi.mock("./FleetOperations", () => ({
  FleetOperationCard: () => null,
  useFleetOperationStarter: () => ({
    operationIds: [],
    startOperation: mocks.startOperation,
  }),
}));
vi.mock("../connection/useFleetView", () => ({
  useFleet: () => ({
    coordinator: mocks.fleetCoordinator,
    view: mocks.fleetView,
    error: null,
    loading: false,
    refresh: () => {},
  }),
}));
vi.mock("../terminal/nativeTerminalModule", () => ({
  hasNativeTerminalSurface: () => mocks.nativeTerminal,
}));
vi.mock("../terminal/NativeTerminalSurface", () => ({
  TerminalSurface: (props: { buffer: string; onInput: (data: string) => void }) => {
    mocks.terminal = props;
    return <div data-sign-in-terminal={props.buffer} />;
  },
}));

import { fleetViewModel } from "@t3tools/client-runtime/fleet";
import { SettingsAgentDetailRouteScreen } from "./SettingsAgentDetailRouteScreen.tsx";
import { SettingsProviderAccountsRouteScreen } from "./SettingsProviderAccountsRouteScreen.tsx";
import { tryOpenExternalUrl } from "../../lib/openExternalUrl";

const USER_CODE = "TEST-CODE";
const PAGE = "https://auth.openai.com/activate";
const PROMPT = "https://claude.ai/login\nPaste code here if prompted";

function provider(input: {
  readonly instanceId: string;
  readonly driver: string;
  readonly auth?: ServerProvider["auth"];
}): { -readonly [Key in keyof ServerProvider]: ServerProvider[Key] } {
  return {
    instanceId: ProviderInstanceId.make(input.instanceId),
    driver: ProviderDriverKind.make(input.driver),
    displayName: input.driver === "claudeAgent" ? "Claude" : "Codex",
    enabled: true,
    installed: true,
    version: null,
    status: "ready",
    auth: input.auth ?? { status: "unauthenticated" },
    checkedAt: "2026-12-03T00:00:00.000Z",
    models: [],
    slashCommands: [],
    skills: [],
    setup: { canAuthenticate: true, canInstall: false },
  };
}

function auth(
  input: Omit<Partial<ProviderAuthState>, "instanceId"> & { instanceId: string },
): ProviderAuthState {
  return {
    instanceId: ProviderInstanceId.make(input.instanceId),
    phase: input.phase ?? "idle",
    flowId: input.flowId ?? null,
    authorizationUrl: input.authorizationUrl ?? null,
    expiresAt: null,
    message: input.message ?? null,
    ...(input.methods ? { methods: input.methods } : {}),
    interaction: input.interaction ?? null,
  };
}

function target(environmentId: string, label: string) {
  return {
    environmentId: EnvironmentId.make(environmentId),
    label,
    serverConfig: { managedPolicy: undefined },
  };
}

/** An agent's screen, or the Agents list without one. */
async function renderScreen(agentKey?: string) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const screen = () =>
    agentKey === undefined ? (
      <SettingsProviderAccountsRouteScreen />
    ) : (
      <SettingsAgentDetailRouteScreen route={{ params: { agentKey } } as never} />
    );
  await act(async () => {
    root.render(screen());
  });
  return {
    container,
    async rerender() {
      await act(async () => {
        root.render(screen());
      });
    },
    async unmount() {
      await act(async () => {
        root.unmount();
      });
      container.remove();
    },
  };
}

function button(container: HTMLElement, label: string) {
  const match = [...container.querySelectorAll("button")].find((entry) =>
    `${entry.getAttribute("aria-label") ?? ""} ${entry.textContent ?? ""}`.includes(label),
  );
  if (match) return match;
  const labels = [...container.querySelectorAll("button")].map(
    (entry) => `${entry.getAttribute("aria-label") ?? ""} | ${entry.textContent ?? ""}`,
  );
  throw new Error(`No button including ${JSON.stringify(label)}. Buttons: ${labels.join(" || ")}`);
}

describe("Android host sign-in", () => {
  afterEach(() => {
    mocks.nativeTerminal = false;
    mocks.fleet = false;
    mocks.terminal = null;
    mocks.inputs = [];
    mocks.providers = new Map();
    mocks.auth = new Map();
    mocks.targets = [];
    mocks.fleetSignIn = null;
    mocks.fleetCoordinator = null;
    mocks.fleetView = null;
    mocks.startOperation.mockClear();
    mocks.commands.start.mockClear();
    mocks.commands.respond.mockClear();
    mocks.commands.cancel.mockClear();
    mocks.commands.respond.mockClear();
  });

  it("shows the selected host and device code, then the fixture account after approval", async () => {
    const native = provider({ instanceId: "codex-native", driver: "codex" });
    mocks.targets = [target("nix-host", "Nix host")];
    mocks.providers = new Map([["nix-host", [native]]]);
    mocks.auth.set(
      "codex-native",
      auth({
        instanceId: "codex-native",
        phase: "waiting",
        flowId: "flow-device",
        message: "Complete sign-in to continue.",
        authorizationUrl: PAGE,
        methods: [
          {
            id: "chatgpt-device-code",
            name: "Sign in with device code",
            description: null,
            type: "agent",
          },
        ],
        interaction: {
          type: "deviceCode",
          id: "interaction-device",
          url: PAGE,
          userCode: USER_CODE,
        },
      }),
    );
    const screen = await renderScreen("codex");
    expect(screen.container.textContent).toContain("Nix host");
    expect(screen.container.textContent).toContain(USER_CODE);
    await act(async () => {
      button(screen.container, "Cancel Codex sign-in").dispatchEvent(
        new MouseEvent("click", { bubbles: true }),
      );
    });
    expect(mocks.commands.cancel).toHaveBeenCalledWith({
      environmentId: EnvironmentId.make("nix-host"),
      input: { instanceId: ProviderInstanceId.make("codex-native"), flowId: "flow-device" },
    });

    native.auth = { status: "authenticated", type: "chatgpt", email: "fixture-codex@example.com" };
    mocks.auth.set(
      "codex-native",
      auth({
        instanceId: "codex-native",
        phase: "succeeded",
        message: "Sign-in complete.",
        methods: [
          {
            id: "chatgpt-device-code",
            name: "Sign in with device code",
            description: null,
            type: "agent",
          },
        ],
      }),
    );
    await screen.rerender();
    expect(screen.container.textContent).toContain("Signed in");
    const accountRow = button(screen.container, "Nix host, Signed in");
    expect(accountRow.textContent).toContain("••••••@••••••");
    expect(accountRow.textContent).not.toContain("fixture-codex@example.com");
    await act(async () => {
      accountRow.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    expect(accountRow.textContent).toContain("fixture-codex@example.com");
    await screen.unmount();
  });

  it("shows a managed host as unable to start device-code sign-in", async () => {
    mocks.targets = [target("managed-host", "Managed host")];
    mocks.providers = new Map([
      ["managed-host", [provider({ instanceId: "codex-managed", driver: "codex" })]],
    ]);
    mocks.auth.set(
      "codex-managed",
      auth({
        instanceId: "codex-managed",
        methods: [
          { id: "chatgpt", name: "Sign in with ChatGPT", description: null, type: "agent" },
        ],
      }),
    );
    const screen = await renderScreen("codex");
    expect(screen.container.textContent).toContain("Managed host");
    expect(screen.container.textContent).toContain(
      "This host does not offer device-code sign-in from the phone.",
    );
    expect(
      [...screen.container.querySelectorAll("button")].some((entry) =>
        `${entry.getAttribute("aria-label") ?? ""} ${entry.textContent ?? ""}`.includes(
          "Sign in to Codex",
        ),
      ),
    ).toBe(false);
    expect(mocks.commands.start).not.toHaveBeenCalled();
    await screen.unmount();
  });

  it("writes a Claude code into the same host prompt and keeps it out of a form", async () => {
    mocks.nativeTerminal = true;
    mocks.targets = [target("nix-host", "Nix host")];
    mocks.providers = new Map([
      ["nix-host", [provider({ instanceId: "claude-native", driver: "claudeAgent" })]],
    ]);
    mocks.auth.set(
      "claude-native",
      auth({
        instanceId: "claude-native",
        phase: "waiting",
        flowId: "flow-claude",
        message: "Complete sign-in to continue.",
        methods: [
          {
            id: "claude-host-login",
            name: "Sign in with Claude",
            description: null,
            type: "agent",
          },
        ],
        interaction: { type: "terminal", id: "interaction-claude", output: PROMPT },
      }),
    );
    const screen = await renderScreen("claudeAgent");
    expect(
      screen.container
        .querySelector("[data-sign-in-terminal]")
        ?.getAttribute("data-sign-in-terminal"),
    ).toBe(PROMPT);
    expect(screen.container.textContent).not.toContain("Return to sign-in");
    expect(mocks.inputs).toEqual([]);
    await act(async () => {
      mocks.terminal?.onInput("fixture-code");
      await Promise.resolve();
    });
    expect(mocks.commands.respond).toHaveBeenCalledWith({
      environmentId: EnvironmentId.make("nix-host"),
      input: {
        instanceId: ProviderInstanceId.make("claude-native"),
        flowId: "flow-claude",
        interactionId: "interaction-claude",
        response: { type: "terminal", data: "fixture-code" },
      },
    });
    expect(screen.container.textContent).not.toContain("fixture-code");
    expect(mocks.inputs).toEqual([]);
    await screen.unmount();
  });

  it("does not offer a code field when the phone has no sign-in terminal", async () => {
    mocks.targets = [target("nix-host", "Nix host")];
    mocks.providers = new Map([
      ["nix-host", [provider({ instanceId: "claude-native", driver: "claudeAgent" })]],
    ]);
    mocks.auth.set(
      "claude-native",
      auth({
        instanceId: "claude-native",
        phase: "waiting",
        flowId: "flow-claude",
        message: "Complete sign-in to continue.",
        methods: [
          {
            id: "claude-host-login",
            name: "Sign in with Claude",
            description: null,
            type: "agent",
          },
        ],
        interaction: { type: "terminal", id: "interaction-claude", output: PROMPT },
      }),
    );
    const screen = await renderScreen("claudeAgent");
    expect(screen.container.querySelector("[data-sign-in-terminal]")).toBeNull();
    expect(screen.container.textContent).toContain("can't show the sign-in prompt");
    expect(screen.container.textContent).not.toContain("Return to sign-in");
    expect(mocks.inputs).toEqual([]);
    expect(mocks.commands.respond).not.toHaveBeenCalled();
    await screen.unmount();
  });

  it("opens the provider's sign-in page once the host returns it, and keeps the button", async () => {
    const claude = provider({ instanceId: "claude-fleet", driver: "claudeAgent" });
    mocks.targets = [target("nix-host", "Nix host")];
    mocks.providers = new Map([["nix-host", [claude]]]);
    const methods = [
      {
        id: "claude-browser",
        name: "Sign in with Claude",
        description: null,
        type: "agent" as const,
        remoteCapable: true,
        preferred: true,
      },
    ];
    mocks.auth.set("claude-fleet", auth({ instanceId: "claude-fleet", methods }));
    const opened = vi.mocked(tryOpenExternalUrl);
    opened.mockClear();
    const screen = await renderScreen("claudeAgent");
    await act(async () => {
      button(screen.container, "Sign in to Claude").dispatchEvent(
        new MouseEvent("click", { bubbles: true }),
      );
    });
    expect(opened).not.toHaveBeenCalled();
    const page = "https://claude.ai/oauth/authorize?state=fixture";
    mocks.auth.set(
      "claude-fleet",
      auth({
        instanceId: "claude-fleet",
        phase: "waiting",
        flowId: "flow-1",
        methods,
        interaction: {
          type: "browser",
          id: "interaction-browser",
          url: page,
          requiresConsent: false,
        },
      }),
    );
    await screen.rerender();
    await screen.rerender();
    expect(opened.mock.calls).toEqual([[page, "provider-auth"]]);
    await act(async () => {
      button(screen.container, "Open sign-in page").dispatchEvent(
        new MouseEvent("click", { bubbles: true }),
      );
    });
    expect(opened).toHaveBeenCalledTimes(2);
    await screen.unmount();
  });

  it("offers the method the host prefers and sends the code the provider page shows", async () => {
    const claude = provider({ instanceId: "claude-fleet", driver: "claudeAgent" });
    mocks.targets = [target("nix-host", "Nix host")];
    mocks.providers = new Map([["nix-host", [claude]]]);
    const methods = [
      {
        id: "host-terminal",
        name: "Sign in on the host",
        description: null,
        type: "terminal" as const,
        remoteCapable: false,
      },
      {
        id: "claude-browser-code",
        name: "Sign in with Claude",
        description: null,
        type: "agent" as const,
        remoteCapable: true,
        preferred: true,
        credentialScope: "fleet-replicable" as const,
      },
    ];
    mocks.auth.set("claude-fleet", auth({ instanceId: "claude-fleet", methods }));
    const screen = await renderScreen("claudeAgent");
    await act(async () => {
      button(screen.container, "Sign in to Claude").dispatchEvent(
        new MouseEvent("click", { bubbles: true }),
      );
    });
    expect(mocks.commands.start).toHaveBeenCalledWith({
      environmentId: EnvironmentId.make("nix-host"),
      input: {
        instanceId: ProviderInstanceId.make("claude-fleet"),
        methodId: "claude-browser-code",
        interactionKinds: ["browser", "deviceCode", "credentials", "code", "terminal"],
      },
    });

    mocks.auth.set(
      "claude-fleet",
      auth({
        instanceId: "claude-fleet",
        phase: "waiting",
        flowId: "flow-code",
        methods,
        interaction: {
          type: "code",
          id: "interaction-code",
          url: "https://claude.ai/oauth/authorize",
          label: "Authentication code",
        },
      }),
    );
    await screen.rerender();
    expect(button(screen.container, "Continue").hasAttribute("disabled")).toBe(true);
    const field = screen.container.querySelector<HTMLInputElement>(
      'input[aria-label="Authentication code"]',
    )!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
        field,
        " CODE-1234 ",
      );
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => {
      button(screen.container, "Continue").dispatchEvent(
        new MouseEvent("click", { bubbles: true }),
      );
    });
    expect(mocks.commands.respond).toHaveBeenCalledWith({
      environmentId: EnvironmentId.make("nix-host"),
      input: {
        instanceId: ProviderInstanceId.make("claude-fleet"),
        flowId: "flow-code",
        interactionId: "interaction-code",
        response: { type: "code", value: "CODE-1234" },
      },
    });
    button(screen.container, "Open sign-in page");
    await screen.unmount();
  });

  describe("one sign-in for every host", () => {
    const SHARED = {
      id: "claude-setup-token",
      name: "Sign in with Claude for every host",
      description: null,
      type: "agent" as const,
      remoteCapable: true,
      preferred: true,
      credentialScope: "fleet-replicable" as const,
    };
    // apex (connected, coordinator), p1 (connected), mack and macked (from their records).
    // `signedIn` names the hosts signed in to Claude.
    function fleetOfFour(signedIn: ReadonlyArray<string>) {
      mocks.targets = [target("nix-host", "apex"), target("managed-host", "p1")];
      const claude = (host: string) =>
        provider({
          instanceId: "claudeAgent",
          driver: "claudeAgent",
          auth: { status: signedIn.includes(host) ? "authenticated" : "unauthenticated" },
        });
      mocks.providers = new Map([
        ["nix-host", [claude("apex")]],
        ["managed-host", [claude("p1")]],
      ]);
      mocks.auth.set("claudeAgent", auth({ instanceId: "claudeAgent", methods: [SHARED] }));
      mocks.fleetCoordinator = EnvironmentId.make("nix-host");
      const hosts = [
        ["nix-host", "apex"],
        ["managed-host", "p1"],
        ["mack-host", "mack"],
        ["macked-host", "macked"],
      ] as const;
      // Join order, not alphabetical: the page must not depend on it.
      const members = [hosts[1], hosts[3], hosts[0], hosts[2]].map(([id, name]) => ({
        environmentId: EnvironmentId.make(id),
        name,
        origin: `https://${name}.fleet.invalid`,
      }));
      const records = hosts.map(([id, name]) => ({
        environmentId: EnvironmentId.make(id),
        name,
        // Reported after the page opened: no host reads "Not responding".
        observedAt: "2999-01-01T00:00:00.000Z",
        providers: [
          {
            instanceId: ProviderInstanceId.make("claudeAgent"),
            driver: ProviderDriverKind.make("claudeAgent"),
            enabled: true,
            installed: true,
            auth: { status: signedIn.includes(name) ? "authenticated" : "unauthenticated" },
          },
        ],
      }));
      mocks.fleetView = { model: fleetViewModel(members, records as never) };
    }
    const hostOrder = (container: HTMLElement) =>
      [...container.querySelectorAll("div[aria-label]")]
        .map((row) => /^([a-z0-9]+): /.exec(row.getAttribute("aria-label") ?? "")?.[1])
        .filter((name) => ["apex", "mack", "macked", "p1"].includes(name ?? ""));

    it("offers one Sign in when no host is signed in", async () => {
      fleetOfFour([]);
      const screen = await renderScreen("claudeAgent");
      expect(screen.container.textContent).toContain(
        "Not signed in. Sign in once and RoboCode shares it to all 4 hosts.",
      );
      await act(async () => {
        button(screen.container, "Sign in").dispatchEvent(
          new MouseEvent("click", { bubbles: true }),
        );
      });
      expect(mocks.commands.start).toHaveBeenCalledWith(
        expect.objectContaining({ environmentId: "nix-host" }),
      );
      expect(mocks.startOperation).not.toHaveBeenCalled();
      await screen.unmount();
    });

    it("3 of 4: shares to mack only, from a signed-in host, and starts no sign-in", async () => {
      fleetOfFour(["apex", "macked", "p1"]);
      const screen = await renderScreen("claudeAgent");
      expect(screen.container.textContent).toContain("Signed in on 3 of 4 hosts. mack is missing.");
      await act(async () => {
        button(screen.container, "Share to mack").dispatchEvent(
          new MouseEvent("click", { bubbles: true }),
        );
      });
      expect(mocks.startOperation).toHaveBeenCalledOnce();
      const [request, targets, hosts, via] = mocks.startOperation.mock.calls[0]!;
      expect(request).toMatchObject({ kind: "credential.propagate", instanceId: "claudeAgent" });
      expect(targets).toEqual(["mack-host"]);
      expect(hosts).toEqual(["mack-host"]);
      expect(via).toBe("nix-host");
      expect(mocks.commands.start).not.toHaveBeenCalled();
      // The progress is in mack's own row, in place; no card is inserted.
      expect(screen.container.textContent).toContain("Sharing…");
      await screen.unmount();
    });

    it("keeps one host order, whatever each host's state", async () => {
      fleetOfFour(["apex", "macked", "p1"]);
      const screen = await renderScreen("claudeAgent");
      const before = hostOrder(screen.container);
      fleetOfFour(["apex", "mack", "macked", "p1"]);
      await screen.rerender();
      expect(before).toEqual(["apex", "mack", "macked", "p1"]);
      expect(hostOrder(screen.container)).toEqual(before);
      expect(screen.container.textContent).toContain("✓ Signed in on all 4 hosts.");
      await screen.unmount();
    });

    it("keeps the code while Claude checks it, and asks again when Claude refuses it", async () => {
      fleetOfFour([]);
      const screen = await renderScreen("claudeAgent");
      await act(async () => {
        button(screen.container, "Sign in").dispatchEvent(
          new MouseEvent("click", { bubbles: true }),
        );
      });
      const codeStep = (message: string | null, phase: "waiting" | "verifying" = "waiting") =>
        mocks.auth.set(
          "claudeAgent",
          auth({
            instanceId: "claudeAgent",
            methods: [SHARED],
            phase,
            flowId: "flow-1",
            message,
            ...(phase === "waiting"
              ? {
                  interaction: {
                    type: "code",
                    id: "flow-1",
                    url: "https://claude.ai/oauth/authorize?x=1",
                    label: "Code from the Claude sign-in page",
                  },
                }
              : {}),
          }),
        );
      codeStep(null);
      await screen.rerender();
      const field = () =>
        screen.container.querySelector(
          'input[placeholder="Paste the code from the Claude sign-in page"]',
        ) as HTMLInputElement;
      await act(async () => {
        const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
        setValue.call(field(), "pasted-code#state");
        field().dispatchEvent(new Event("input", { bubbles: true }));
      });
      await act(async () => {
        button(screen.container, "Continue").dispatchEvent(
          new MouseEvent("click", { bubbles: true }),
        );
      });
      expect(mocks.commands.respond).toHaveBeenCalledWith(
        expect.objectContaining({
          input: expect.objectContaining({
            response: { type: "code", value: "pasted-code#state" },
          }),
        }),
      );
      codeStep("Checking code…", "verifying");
      await screen.rerender();
      expect(screen.container.textContent).toContain("Checking code…");
      expect(field().value).toBe("pasted-code#state");
      expect(field().disabled).toBe(true);
      codeStep("That code didn't work. Paste it again or open the sign-in page for a new one.");
      await screen.rerender();
      expect(screen.container.textContent).toContain(
        "That code didn't work. Paste it again or open the sign-in page for a new one.",
      );
      expect(field().value).toBe("pasted-code#state");
      expect(field().disabled).toBe(false);
      expect(() => button(screen.container, "Open sign-in page")).not.toThrow();
      await screen.unmount();
    });

    // rc13: back from the browser, the page started a second sign-in while apex reconnected.
    it("shows a sign-in already running on the host and never starts another", async () => {
      fleetOfFour([]);
      mocks.auth.set(
        "claudeAgent",
        auth({
          instanceId: "claudeAgent",
          methods: [SHARED],
          phase: "waiting",
          flowId: "flow-running",
          interaction: {
            type: "code",
            id: "flow-running",
            url: "https://claude.ai/oauth/authorize?x=1",
            label: "Code from the Claude sign-in page",
          },
        }),
      );
      const screen = await renderScreen("claudeAgent");
      expect(
        screen.container.querySelector(
          'input[placeholder="Paste the code from the Claude sign-in page"]',
        ),
      ).not.toBeNull();
      expect(() => button(screen.container, "Open sign-in page")).not.toThrow();
      expect(mocks.commands.start).not.toHaveBeenCalled();
      await screen.unmount();
    });

    it("signs in host by host when the agent cannot share", async () => {
      fleetOfFour([]);
      mocks.auth.set(
        "claudeAgent",
        auth({ instanceId: "claudeAgent", methods: [{ ...SHARED, credentialScope: "per-host" }] }),
      );
      const screen = await renderScreen("claudeAgent");
      expect(screen.container.textContent).not.toContain("Sign in once");
      await screen.unmount();
    });
  });

  describe("text that sends the user out of the app", () => {
    const DOCS = "No in-app sign-in advertised. Follow the provider's docs to finish setup.";
    function externalSetupHost() {
      const registry = provider({ instanceId: "registry", driver: "acpRegistry" });
      registry.setup = {
        canAuthenticate: false,
        canInstall: false,
        documentationUrl: "https://docs.example.invalid/setup",
      };
      mocks.targets = [target("nix-host", "Nix host")];
      mocks.providers = new Map([["nix-host", [registry]]]);
      mocks.auth.set("registry", auth({ instanceId: "registry", methods: [] }));
    }

    it("stays as upstream wrote it outside a fleet build", async () => {
      externalSetupHost();
      const screen = await renderScreen("acpRegistry:registry");
      expect(screen.container.textContent).toContain(DOCS);
      button(screen.container, "Docs");
      await screen.unmount();
    });

    it("is not reachable in a fleet build", async () => {
      mocks.fleet = true;
      externalSetupHost();
      const screen = await renderScreen("acpRegistry:registry");
      const text = screen.container.textContent ?? "";
      expect(text).not.toContain(DOCS);
      expect(text).toContain("This host has no sign-in the app can run yet.");
      expect(() => button(screen.container, "Docs")).toThrow();
      await screen.unmount();
    });
  });

  describe("an agent's screen", () => {
    it("turns Mistral on for every host, including the switch inside its config", async () => {
      mocks.targets = [
        {
          ...target("nix-host", "apex"),
          serverConfig: {
            managedPolicy: undefined,
            settings: {
              providerInstances: {
                mistral: { driver: "mistral", config: { enabled: false, allowance: "vibe" } },
              },
            },
          },
        },
      ];
      mocks.providers = new Map([
        [
          "nix-host",
          [{ ...provider({ instanceId: "mistral", driver: "mistral" }), enabled: false }],
        ],
      ]);
      const screen = await renderScreen("mistral");
      await act(async () => {
        button(screen.container, "Turn on").dispatchEvent(
          new MouseEvent("click", { bubbles: true }),
        );
        await Promise.resolve();
      });
      expect(mocks.commands.mutate).toHaveBeenCalledWith({
        environmentId: EnvironmentId.make("nix-host"),
        input: {
          patch: {},
          providerInstanceMutation: {
            operation: "upsert",
            instanceId: ProviderInstanceId.make("mistral"),
            instance: {
              driver: "mistral",
              enabled: true,
              config: { enabled: true, allowance: "vibe" },
            },
          },
        },
      });
      await screen.unmount();
    });
  });

  describe("the Agents list", () => {
    it("shows one row per agent with its status, and keeps agents off everywhere apart", async () => {
      mocks.targets = [target("nix-host", "apex"), target("managed-host", "p1")];
      mocks.providers = new Map([
        [
          "nix-host",
          [
            provider({ instanceId: "codex", driver: "codex", auth: { status: "authenticated" } }),
            { ...provider({ instanceId: "mistral", driver: "mistral" }), enabled: false },
          ],
        ],
        [
          "managed-host",
          [
            provider({ instanceId: "codex", driver: "codex" }),
            { ...provider({ instanceId: "mistral", driver: "mistral" }), enabled: false },
          ],
        ],
      ]);
      const screen = await renderScreen();
      const text = screen.container.textContent ?? "";
      expect(text).toContain("Signed in on 1 of 2 hosts");
      expect(text).toContain("Show agents that are not set up");
      // Off everywhere: collapsed until asked for, and never a sign-in.
      expect(text).not.toContain("Turned off");
      await act(async () => {
        button(screen.container, "Show").dispatchEvent(new MouseEvent("click", { bubbles: true }));
      });
      expect(screen.container.textContent).toContain("Turned off");
      expect(() => button(screen.container, "Sign in")).toThrow();
      await act(async () => {
        button(screen.container, "Codex").dispatchEvent(new MouseEvent("click", { bubbles: true }));
      });
      expect(mocks.navigate).toHaveBeenCalledWith("SettingsAgentDetail", { agentKey: "codex" });
      await screen.unmount();
    });
  });
});
