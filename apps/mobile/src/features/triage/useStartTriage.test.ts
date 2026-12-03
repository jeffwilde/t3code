import { EnvironmentId } from "@t3tools/contracts";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

const mocks = vi.hoisted(() => ({
  fleet: false,
  alerts: [] as Array<{ title: string; message: string; buttons?: Array<{ text: string }> }>,
}));

vi.mock("@react-navigation/native", () => ({
  useNavigation: () => ({ getState: () => ({ index: 0, routes: [{ key: "home" }] }) }),
}));
vi.mock("expo-clipboard", () => ({ setStringAsync: vi.fn(async () => true) }));
vi.mock("gt-react-native", () => ({
  useGT:
    () =>
    (strings: unknown, ...values: unknown[]) =>
      Array.isArray(strings)
        ? strings
            .map((part, index) => {
              const value = values[index];
              return `${String(part)}${value && typeof value === "object" ? Object.values(value).join("") : (value ?? "")}`;
            })
            .join("")
        : String(strings),
}));
vi.mock("../../i18n/messages", () => ({ m: {} }));
vi.mock("../../components/ui/Dialog", () => ({
  alert: (title: string, message: string, buttons?: Array<{ text: string }>) =>
    mocks.alerts.push({ title, message, ...(buttons ? { buttons } : {}) }),
}));
vi.mock("../../state/projects", () => ({ projectEnvironment: { openScratch: {} } }));
vi.mock("../../state/use-atom-command", () => ({
  useAtomCommand: () => async () => ({
    _tag: "Failure",
    cause: { _tag: "Fail", error: new Error("No scratch projects here.") },
  }),
}));
vi.mock("@t3tools/client-runtime/state/runtime", () => ({
  isAtomCommandInterrupted: () => false,
  squashAtomCommandFailure: (result: { cause: { error: Error } }) => result.cause.error,
}));
vi.mock("@t3tools/client-runtime/errors", () => ({ errorDisplayMessage: () => null }));
vi.mock("../../state/use-composer-drafts", () => ({
  createNewTaskDraft: vi.fn(),
  setComposerDraftText: vi.fn(),
  waitForComposerDraftsLoaded: vi.fn(async () => undefined),
}));
vi.mock("../layout/workspace/useSelectWorkspaceDetail", () => ({
  useSelectWorkspaceDetail: () => vi.fn(),
}));
vi.mock("./usePrepareTriage", () => ({ usePrepareTriage: () => vi.fn() }));
vi.mock("../connection/fleetBuild", () => ({ isFleetBuild: () => mocks.fleet }));

import { useStartTriage } from "./useStartTriage";

afterEach(() => {
  mocks.fleet = false;
  mocks.alerts = [];
});

describe("triage failure", () => {
  it("offers the host command outside a fleet build", async () => {
    await useStartTriage()(EnvironmentId.make("host"));
    expect(mocks.alerts).toHaveLength(1);
    expect(mocks.alerts[0]!.message).toContain("npx t3 triage");
    expect(mocks.alerts[0]!.buttons?.map((button) => button.text)).toContain("Copy command");
  });

  it("names no command in a fleet build", async () => {
    mocks.fleet = true;
    await useStartTriage()(EnvironmentId.make("host"));
    expect(mocks.alerts).toEqual([
      { title: "Could not start triage", message: "No scratch projects here." },
    ]);
  });
});
