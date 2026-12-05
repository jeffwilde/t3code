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
  queries: [] as Array<{ environmentId: string; instanceId: string }>,
  configs: new Map<string, unknown>(),
  fleetView: null as unknown,
  permitted: new Set<string>(),
  started: [] as Array<{ request: unknown; targets: unknown; hosts: unknown; via: unknown }>,
  authStream: [] as ProviderAuthState[],
  fleetSignIn: null as unknown,
  fleetCoordinator: null as unknown,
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
  useAtomValue: (atom: { kind?: string }) =>
    atom.kind === "permission" ? true : atom.kind === "configs" ? mocks.configs : mocks.providers,
}));
vi.mock("../../state/presentation", () => ({
  environmentPresentations: { providersByEnvironmentAtom: { kind: "providers" } },
}));
vi.mock("../../state/query", () => ({
  useEnvironmentQuery: (
    target: { environmentId?: string; input: { instanceId?: unknown } } | null,
  ) => {
    if (target?.input.instanceId !== undefined && target.environmentId !== undefined) {
      const query = {
        environmentId: target.environmentId,
        instanceId: String(target.input.instanceId),
      };
      if (!mocks.queries.some((seen) => JSON.stringify(seen) === JSON.stringify(query))) {
        mocks.queries.push(query);
      }
    }
    return {
      data:
        target?.input.instanceId === undefined
          ? null
          : (mocks.auth.get(String(target.input.instanceId)) ?? null),
      error: null,
      refresh: () => {},
    };
  },
}));
vi.mock("../../state/server", () => ({
  environmentServerConfigsAtom: { kind: "configs" },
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
  useEnvironmentsWithScope: () => mocks.permitted,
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
  AppTextInput: () => <input />,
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
    <div>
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
    startOperation: async (request: unknown, targets: unknown, hosts: unknown, via: unknown) => {
      mocks.started.push({ request, targets, hosts, via });
      return "share-1";
    },
  }),
}));
vi.mock("../connection/fleetClient", async () => {
  const Stream = await import("effect/Stream");
  return {
    phoneFleetRpc: () => ({
      providerAuth: { state: () => Stream.fromIterable(mocks.authStream) },
    }),
  };
});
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
import type { FleetHostRecord, FleetMember } from "@t3tools/contracts";
import { FAKE_FLEET_HOST_RECORDS } from "@t3tools/shared/fleetFixtures";

import * as Dialog from "../../components/ui/Dialog";
import { SettingsAgentDetailRouteScreen } from "./SettingsAgentDetailRouteScreen.tsx";

/**
 * The live rc6 report, through the real useAgentFleetSignIn and fleetSignInPlan: the phone was
 * connected to apex and macked only, while p1 and mack ran the agent too. Only the hosts, the
 * coordinator's sign-in state and the operation starter are stand-ins.
 */
const HOSTS = ["apex", "macked", "p1", "mack"] as const;
const CONNECTED = ["apex", "macked"];
const env = (name: string) => EnvironmentId.make(name);
const members: FleetMember[] = HOSTS.map((name) => ({
  environmentId: env(name),
  name,
  origin: `https://${name}.fleet.invalid`,
}));

interface Agent {
  readonly name: string;
  readonly driver: string;
  readonly methodId: string;
  readonly scope: "fleet-replicable" | "fleet-brokered";
}
const AGENTS: ReadonlyArray<Agent> = [
  {
    name: "Claude",
    driver: "claudeAgent",
    methodId: "claude-setup-token",
    scope: "fleet-replicable",
  },
  { name: "Codex", driver: "codex", methodId: "chatgpt-device-code", scope: "fleet-brokered" },
  { name: "Grok Build", driver: "grok", methodId: "xai-device-code", scope: "fleet-brokered" },
  {
    name: "Mistral Vibe",
    driver: "mistral",
    methodId: "browser-auth-delegated",
    scope: "fleet-replicable",
  },
  { name: "Cursor", driver: "cursor", methodId: "browser", scope: "fleet-replicable" },
];

const snapshot = (driver: string, signedIn: boolean, canAuthenticate = true) =>
  ({
    instanceId: ProviderInstanceId.make(driver),
    driver: ProviderDriverKind.make(driver),
    enabled: true,
    installed: true,
    version: "1.0.0",
    status: "ready",
    auth: { status: signedIn ? "authenticated" : "unauthenticated" },
    checkedAt: "2026-12-04T00:00:00.000Z",
    models: [],
    slashCommands: [],
    skills: [],
    setup: { canAuthenticate, canInstall: false },
  }) as unknown as ServerProvider;

/** All four hosts connected unless `connected` says otherwise; apex is the phone's coordinator. */
function fleet(
  driver: string,
  signedIn: (host: string) => boolean,
  options: {
    readonly canAuthenticate?: boolean;
    readonly connected?: ReadonlyArray<string>;
    readonly runsOn?: (host: string) => boolean;
  } = {},
) {
  const connected = options.connected ?? HOSTS;
  const runs = options.runsOn ?? (() => true);
  const live = (name: string) => ({
    ...snapshot(driver, signedIn(name), options.canAuthenticate ?? true),
    installed: runs(name),
  });
  mocks.fleet = true;
  mocks.targets = connected.map((name) => ({
    environmentId: env(name),
    label: name,
    serverConfig: { managedPolicy: undefined, settings: { providerInstances: {} } },
  }));
  mocks.providers = new Map(connected.map((name) => [name, [live(name)]]));
  mocks.configs = new Map(connected.map((name) => [name, { providers: [live(name)] }]));
  mocks.permitted = new Set(connected);
  const template = FAKE_FLEET_HOST_RECORDS[0]!;
  const records: FleetHostRecord[] = HOSTS.map((name) => ({
    ...template,
    environmentId: env(name),
    name,
    providers: [
      {
        instanceId: ProviderInstanceId.make(driver),
        driver: ProviderDriverKind.make(driver),
        enabled: true,
        installed: runs(name),
        auth: { status: signedIn(name) ? "authenticated" : "unauthenticated" },
      },
    ],
  }));
  mocks.fleetView = { model: fleetViewModel(members, records) };
  mocks.fleetCoordinator = env("apex");
}

const methodsFor = (agent: Agent) => [
  {
    id: agent.methodId,
    name: agent.methodId,
    description: null,
    type: "agent" as const,
    remoteCapable: true,
    preferred: true,
    credentialScope: agent.scope,
  },
];
const authState = (agent: Agent, phase: ProviderAuthState["phase"]): ProviderAuthState =>
  auth({ instanceId: agent.driver, phase, methods: methodsFor(agent), flowId: "flow-1" });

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

/** An agent's screen, or the Agents list without one. */
async function renderScreen(agentKey?: string) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const screen = () => (
    <SettingsAgentDetailRouteScreen route={{ params: { agentKey: agentKey! } } as never} />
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

describe("one sign-in from the phone, through the real fleet sign-in hook", () => {
  afterEach(() => {
    mocks.queries = [];
    mocks.started = [];
    mocks.authStream = [];
    mocks.configs = new Map();
    mocks.fleetView = null;
    mocks.fleetCoordinator = null;
    mocks.auth = new Map();
    mocks.commands.start.mockClear();
    vi.mocked(Dialog.alert).mockClear();
    mocks.started = [];
  });

  it.each(AGENTS)(
    "$name: tap → sign-in on the coordinator → one share to every other host that runs it",
    async (agent) => {
      fleet(agent.driver, () => false);
      mocks.auth.set(agent.driver, authState(agent, "idle"));
      const screen = await renderScreen(agent.driver);
      expect(mocks.queries).toEqual([{ environmentId: "apex", instanceId: agent.driver }]);
      expect(screen.container.textContent).toContain(
        "Not signed in. Sign in once and RoboCode shares it to all 4 hosts.",
      );
      await act(async () => {
        button(screen.container, "Sign in").dispatchEvent(
          new MouseEvent("click", { bubbles: true }),
        );
      });
      expect(mocks.commands.start).toHaveBeenCalledWith({
        environmentId: env("apex"),
        input: {
          instanceId: ProviderInstanceId.make(agent.driver),
          methodId: agent.methodId,
          interactionKinds: ["browser", "deviceCode", "credentials", "code", "terminal"],
        },
      });
      // Nothing is shared until the sign-in finishes.
      expect(mocks.started).toEqual([]);
      mocks.auth.set(agent.driver, authState(agent, "succeeded"));
      await screen.rerender();
      await vi.waitFor(() => expect(mocks.started).toHaveLength(1));
      const others = ["mack", "macked", "p1"].map(env);
      expect(mocks.started).toEqual([
        {
          request: {
            kind: "credential.propagate",
            instanceId: agent.driver,
            methodId: agent.methodId,
            mode: agent.scope,
            // The one tap also approves replacing an older key a host holds for the agent.
            replace: true,
          },
          targets: others,
          hosts: others,
          via: env("apex"),
        },
      ]);
      expect(screen.container.textContent).toContain("Signed in. Sharing to 4 hosts…");
      await screen.unmount();
    },
  );

  // Mistral Vibe not running on the phone's coordinator: the sign-in runs on the first host, by
  // name, that runs it, and the share starts there too, since that host holds the credential.
  it("signs in and shares from a host that runs the agent when the coordinator does not", async () => {
    const vibe = AGENTS[3]!;
    fleet(vibe.driver, () => false, { runsOn: (host) => host === "mack" || host === "p1" });
    mocks.auth.set(vibe.driver, authState(vibe, "idle"));
    const screen = await renderScreen(vibe.driver);
    expect(mocks.queries).toEqual([{ environmentId: "mack", instanceId: vibe.driver }]);
    await act(async () => {
      button(screen.container, "Sign in").dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    expect(mocks.commands.start).toHaveBeenCalledWith(
      expect.objectContaining({ environmentId: env("mack") }),
    );
    mocks.auth.set(vibe.driver, authState(vibe, "succeeded"));
    await screen.rerender();
    await vi.waitFor(() => expect(mocks.started).toHaveLength(1));
    expect(mocks.started[0]).toMatchObject({ targets: [env("p1")], via: env("mack") });
    await screen.unmount();
  });

  it("says so in the card, never in a dialog, when the sign-in ends without being shared", async () => {
    const claude = AGENTS[0]!;
    fleet(claude.driver, () => false);
    mocks.auth.set(claude.driver, authState(claude, "idle"));
    const screen = await renderScreen(claude.driver);
    await act(async () => {
      button(screen.container, "Sign in").dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    mocks.auth.set(claude.driver, authState(claude, "failed"));
    await screen.rerender();
    expect(screen.container.textContent).toContain("Sign-in didn't finish. Nothing was shared.");
    expect(() => button(screen.container, "Try again")).not.toThrow();
    expect(vi.mocked(Dialog.alert)).not.toHaveBeenCalled();
    expect(mocks.started).toEqual([]);
    await screen.unmount();
  });

  it("shares to the hosts that miss it, including ones this phone is not connected to", async () => {
    const claude = AGENTS[0]!;
    // Signed in on the two hosts the phone follows; p1 and mack are not.
    fleet(claude.driver, (host) => CONNECTED.includes(host), { connected: CONNECTED });
    mocks.auth.set(claude.driver, authState(claude, "idle"));
    const screen = await renderScreen(claude.driver);
    expect(screen.container.textContent).toContain(
      "Signed in on 2 of 4 hosts. mack and p1 are missing.",
    );
    await act(async () => {
      button(screen.container, "Share to 2 hosts").dispatchEvent(
        new MouseEvent("click", { bubbles: true }),
      );
    });
    expect(mocks.started).toEqual([
      expect.objectContaining({
        targets: [env("mack"), env("p1")],
        hosts: [env("mack"), env("p1")],
        via: env("apex"),
      }),
    ]);
    expect(mocks.commands.start).not.toHaveBeenCalled();
    await screen.unmount();
  });

  it("never asks a host for sign-in state of an agent it cannot sign in", async () => {
    fleet("opencode", () => false, { canAuthenticate: false });
    const screen = await renderScreen("opencode");
    expect(mocks.queries).toEqual([]);
    expect(() => button(screen.container, "Sign in")).toThrow();
    await screen.unmount();
  });
});
