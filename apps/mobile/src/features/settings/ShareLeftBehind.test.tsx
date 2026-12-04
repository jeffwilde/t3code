import {
  EnvironmentId,
  ProviderDriverKind,
  ProviderInstanceId,
  type FleetMember,
  type FleetOperation,
} from "@t3tools/contracts";
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";

const mocks = vi.hoisted(() => ({ operation: null as unknown }));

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
  useLocale: () => "en",
}));
vi.mock("../../components/ProviderIcon", () => ({ ProviderIcon: () => null }));
vi.mock("../../components/ui/ControlPill", () => ({
  ControlPill: (props: { label: string; onPress: () => void }) => (
    <button onClick={props.onPress}>{props.label}</button>
  ),
}));
vi.mock("../../components/ui/ListRowLayout", () => ({
  ListRowLayout: (props: { label: string; description: string; accessory: ReactNode }) => (
    <div>
      <span>{props.label}</span>
      <span>{props.description}</span>
      {props.accessory}
    </div>
  ),
}));
vi.mock("./components/SettingsSection", () => ({
  SettingsSection: (props: { title: string; children: ReactNode }) => (
    <section aria-label={props.title}>{props.children}</section>
  ),
}));
vi.mock("../../state/query", () => ({
  useEnvironmentQuery: () => ({ data: mocks.operation, error: null }),
}));
vi.mock("../../state/server", () => ({
  serverEnvironment: { fleetOperationState: (target: unknown) => target },
}));

import { ShareLeftBehind } from "./ShareLeftBehind";

const [apex, p1, mack, macked] = ["apex", "p1", "mack", "macked"].map((id) =>
  EnvironmentId.make(id),
) as [EnvironmentId, EnvironmentId, EnvironmentId, EnvironmentId];
const members = [apex, p1, mack, macked].map(
  (environmentId) => ({ environmentId, name: environmentId }) as unknown as FleetMember,
);
const VIBE = ProviderInstanceId.make("mistral");
const differs =
  "This host has a different credential than the approval replaces; approve replacing it again.";

it("tells the person which hosts kept their older sign-in, with one button that replaces it", () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  // rc9: the share reached apex and p1; both Macs kept older Mistral keys and asked again.
  mocks.operation = {
    id: "fleet-b547ce4240daf85c36d087a72b6ae38b",
    request: {
      kind: "credential.propagate",
      instanceId: VIBE,
      methodId: "browser-auth-delegated",
      mode: "fleet-replicable",
    },
    hosts: {
      [apex]: { phase: "succeeded" },
      [p1]: { phase: "succeeded" },
      [mack]: { phase: "needs-user", detail: differs },
      [macked]: { phase: "needs-user", detail: differs },
    },
    phase: "partial",
  } as unknown as FleetOperation;
  const startOperation = vi.fn(async () => true);
  const container = document.createElement("div");
  const root = createRoot(container);
  try {
    act(() =>
      root.render(
        <ShareLeftBehind
          share={{
            instanceId: VIBE,
            operationId: "fleet-b547ce4240daf85c36d087a72b6ae38b",
            via: apex,
          }}
          agent="Mistral Vibe"
          driver={ProviderDriverKind.make("mistral")}
          members={members}
          operations={{ startOperation, operationIds: [], coordinatorOf: () => apex }}
          standalone
        />,
      ),
    );
    expect(container.querySelector("section")?.getAttribute("aria-label")).toBe("Needs attention");
    expect(container.textContent).toContain("mack and macked kept an older Mistral Vibe sign-in");
    expect(container.textContent).toContain("Replace it with the one this phone shared.");
    const buttons = [...container.querySelectorAll("button")];
    expect(buttons.map((button) => button.textContent)).toEqual(["Replace"]);
    act(() => buttons[0]!.click());
    expect(startOperation).toHaveBeenCalledWith(
      {
        kind: "credential.propagate",
        instanceId: VIBE,
        methodId: "browser-auth-delegated",
        mode: "fleet-replicable",
        replace: true,
      },
      [apex, mack, macked],
      [mack, macked],
      apex,
    );
  } finally {
    act(() => root.unmount());
  }
});

it("shows nothing once every host took the sign-in", () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  mocks.operation = {
    id: "op",
    request: {
      kind: "credential.propagate",
      instanceId: VIBE,
      methodId: "m",
      mode: "fleet-replicable",
    },
    hosts: { [apex]: { phase: "succeeded" }, [mack]: { phase: "succeeded" } },
    phase: "succeeded",
  } as unknown as FleetOperation;
  const container = document.createElement("div");
  const root = createRoot(container);
  try {
    act(() =>
      root.render(
        <ShareLeftBehind
          share={{ instanceId: VIBE, operationId: "op", via: apex }}
          agent="Mistral Vibe"
          driver={ProviderDriverKind.make("mistral")}
          members={members}
          operations={{ startOperation: vi.fn(), operationIds: [], coordinatorOf: () => apex }}
        />,
      ),
    );
    expect(container.textContent).toBe("");
  } finally {
    act(() => root.unmount());
  }
});
