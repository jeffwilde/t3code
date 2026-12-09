import {
  EnvironmentId,
  type ChangePolicy,
  type FleetMember,
  type FleetOperation,
} from "@t3tools/contracts";
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

const mocks = vi.hoisted(() => ({
  operation: null as unknown,
  alerts: [] as Array<{
    title: string;
    message: string;
    buttons: Array<{ text: string; onPress?: () => void }>;
  }>,
  respond: vi.fn(async () => ({ _tag: "Success" as const })),
  cancel: vi.fn(async () => ({ _tag: "Success" as const })),
  navigate: vi.fn(),
  button: ({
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
function text(strings: unknown, ...values: unknown[]) {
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

vi.mock("gt-react-native", () => ({
  useGT: () => text,
  useMessages: () => text,
  plural: (_values: unknown, branches: Record<string, unknown>) => branches.other,
  part: text,
}));
vi.mock("react-native", () => ({
  View: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
}));
vi.mock("@react-navigation/native", () => ({
  useNavigation: () => ({ navigate: mocks.navigate }),
}));
vi.mock("../../components/ui/AppText", () => ({
  AppText: ({ children }: { children?: ReactNode }) => <span>{children}</span>,
}));
vi.mock("../../components/ui/Dialog", () => ({
  alert: (
    title: string,
    message: string,
    buttons: Array<{ text: string; onPress?: () => void }> = [],
  ) => mocks.alerts.push({ title, message, buttons }),
}));
vi.mock("../../components/ui/ListActionRow", () => ({ ListActionRow: mocks.button }));
vi.mock("../../components/ui/ControlPill", () => ({ ControlPill: mocks.button }));
vi.mock("./components/SettingsSection", () => ({
  SettingsSection: ({ title, children }: { title?: string; children?: ReactNode }) => (
    <section aria-label={title}>{children}</section>
  ),
}));
vi.mock("../../i18n/messages", () => ({ m: {} }));
vi.mock("../../state/query", () => ({
  useEnvironmentQuery: () => ({ data: mocks.operation, error: null }),
}));
vi.mock("../../state/server", () => ({
  serverEnvironment: {
    fleetOperationState: (target: unknown) => target,
    startFleetOperation: { name: "start" },
    respondFleetOperation: { name: "respond" },
    cancelFleetOperation: { name: "cancel" },
  },
}));
vi.mock("../../state/use-atom-command", () => ({
  useAtomCommand: (command: { name: string }) =>
    command.name === "respond" ? mocks.respond : mocks.cancel,
}));

import { provideOwnerApprovalSigner } from "../connection/ownerApproval";
import { ChangesSection } from "./ChangesSection";
import { FleetOperationCard } from "./FleetOperations";

const ALPHA = EnvironmentId.make("host-alpha");
const BETA = EnvironmentId.make("host-beta");
const members: ReadonlyArray<FleetMember> = [
  { environmentId: ALPHA, name: "alpha", origin: "https://alpha.example.invalid" },
  { environmentId: BETA, name: "beta", origin: "https://beta.example.invalid" },
];

async function render(node: ReactNode) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  await act(async () => root.render(node));
  return {
    container,
    click: async (label: string) => {
      const target = [...container.querySelectorAll("button")].find(
        (entry) => entry.getAttribute("aria-label") === label,
      );
      if (!target) throw new Error(`No button ${label}`);
      await act(async () => target.dispatchEvent(new MouseEvent("click", { bubbles: true })));
    },
    unmount: async () => {
      await act(async () => root.unmount());
      container.remove();
    },
  };
}

afterEach(() => {
  provideOwnerApprovalSigner(null);
  mocks.alerts = [];
  mocks.respond.mockClear();
  mocks.navigate.mockClear();
});

describe("ask-first card", () => {
  const operation: FleetOperation = {
    id: "op-1",
    kind: "agent.enable",
    request: { kind: "agent.enable", driver: "codex" as never },
    requestedBy: {},
    createdAt: "2026-12-03T12:00:00.000Z",
    coordinator: ALPHA,
    phase: "running",
    hosts: {
      [ALPHA]: {
        phase: "needs-user",
        interaction: {
          type: "approval",
          id: "ask-1",
          summary: "Enable Codex on every host",
          revision: "abc1234",
          hosts: [ALPHA, BETA],
        },
      },
      [BETA]: { phase: "pending" },
    },
  };

  it("shows the change and the hosts it applies to, and sends an approval with proof", async () => {
    mocks.operation = operation;
    const signed: unknown[] = [];
    provideOwnerApprovalSigner(async (subject) => {
      signed.push(subject);
      return { approval: "signed-approval" };
    });
    const screen = await render(
      <FleetOperationCard coordinator={ALPHA} operationId="op-1" members={members} />,
    );
    expect(screen.container.textContent).toContain("Enable Codex on every host");
    expect(screen.container.textContent).toContain("Revision abc1234");
    expect(screen.container.textContent).toContain("Applies to alpha, beta");
    await screen.click("Approve");
    expect(signed).toEqual([
      {
        type: "respond",
        coordinator: ALPHA,
        operationId: "op-1",
        request: operation.request,
        interactionId: "ask-1",
        response: { type: "approval", approved: true },
        targets: [ALPHA, BETA],
      },
    ]);
    expect(mocks.respond).toHaveBeenCalledWith({
      environmentId: ALPHA,
      input: {
        operationId: "op-1",
        environmentId: ALPHA,
        interactionId: "ask-1",
        response: { type: "approval", approved: true },
        proof: { approval: "signed-approval" },
      },
    });
    await screen.unmount();
  });

  it("sends no approval when this device holds no owner key", async () => {
    mocks.operation = operation;
    const screen = await render(
      <FleetOperationCard coordinator={ALPHA} operationId="op-1" members={members} />,
    );
    await screen.click("Approve");
    expect(mocks.respond).not.toHaveBeenCalled();
    expect(mocks.alerts.map((alert) => alert.title)).toEqual(["Can't approve from this phone"]);
    await screen.click("Decline");
    expect(mocks.respond).toHaveBeenCalledWith({
      environmentId: ALPHA,
      input: {
        operationId: "op-1",
        environmentId: ALPHA,
        interactionId: "ask-1",
        response: { type: "approval", approved: false },
      },
    });
    await screen.unmount();
  });
});

describe("shared sign-in card", () => {
  const share = (hosts: FleetOperation["hosts"]): FleetOperation => ({
    id: "op-share",
    kind: "credential.propagate",
    request: {
      kind: "credential.propagate",
      instanceId: "claudeAgent" as never,
      methodId: "claude-setup-token",
      mode: "fleet-replicable",
    },
    requestedBy: {},
    createdAt: "2026-12-04T12:00:00.000Z",
    coordinator: ALPHA,
    phase: "succeeded",
    hosts,
  });

  it("titles the card with the agent and says a single retried host is signed in", async () => {
    mocks.operation = share({ [ALPHA]: { phase: "succeeded" }, [BETA]: { phase: "succeeded" } });
    const screen = await render(
      <FleetOperationCard
        coordinator={ALPHA}
        operationId="op-share"
        members={members}
        agentLabel="Claude"
      />,
    );
    expect(screen.container.querySelector("section")?.getAttribute("aria-label")).toBe(
      "Sharing Claude sign-in",
    );
    expect(screen.container.textContent).toContain("beta is signed in.");
    await screen.unmount();
  });

  it("shows the failure and a retry, and does not offer signing in on that host", async () => {
    mocks.operation = share({
      [ALPHA]: { phase: "succeeded" },
      [BETA]: {
        phase: "failed",
        detail: "The credential does not match the approved one.",
      },
    });
    const screen = await render(
      <FleetOperationCard
        coordinator={ALPHA}
        operationId="op-share"
        members={members}
        onAgentScreen
        operations={
          {
            operationIds: [],
            startOperation: () => undefined,
            coordinatorOf: () => ALPHA,
          } as never
        }
      />,
    );
    expect(screen.container.textContent).toContain(
      "The credential does not match the approved one.",
    );
    expect(screen.container.textContent).not.toContain("Sign in on beta");
    const labels = [...screen.container.querySelectorAll("button")].map(
      (entry) => entry.getAttribute("aria-label") ?? "",
    );
    expect(labels.some((label) => label.startsWith("Retry"))).toBe(true);
    expect(labels.some((label) => label.startsWith("Sign in on"))).toBe(false);
    await screen.unmount();
  });
});

describe("Changes settings", () => {
  const policy: ChangePolicy = { push: "pull-request", deploy: "ask" };

  it("asks before switching a kind's deploy mode, naming the hosts", async () => {
    const changed = vi.fn();
    const screen = await render(
      <ChangesSection policy={policy} members={members} onChange={changed} />,
    );
    await screen.click("Deploy agent.enable: Automatic");
    expect(changed).not.toHaveBeenCalled();
    expect(mocks.alerts).toHaveLength(1);
    expect(mocks.alerts[0]!.message).toBe("agent.enable: Automatic. Applies to alpha, beta.");
    await act(async () =>
      mocks.alerts[0]!.buttons.find((entry) => entry.text === "Change")!.onPress!(),
    );
    expect(changed).toHaveBeenCalledWith(
      { ...policy, perKind: { "agent.enable": { deploy: "automatic" } } },
      [ALPHA, BETA],
    );
    await screen.unmount();
  });

  it("does nothing when the chosen mode is already in effect", async () => {
    const changed = vi.fn();
    const screen = await render(
      <ChangesSection policy={policy} members={members} onChange={changed} />,
    );
    await screen.click("Push default: Pull request");
    expect(mocks.alerts).toHaveLength(0);
    expect(changed).not.toHaveBeenCalled();
    await screen.unmount();
  });
});
