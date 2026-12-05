import { signInCardState } from "@t3tools/client-runtime/fleet";
import { EnvironmentId, ProviderInstanceId, type ProviderAuthState } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { AgentSignInCard } from "./AgentSignInCard";
import type { AgentSignIn, SignInStage } from "./useAgentSignIn";

const APEX = EnvironmentId.make("apex");
const instanceId = ProviderInstanceId.make("claudeAgent");

function signIn(
  missing: ReadonlyArray<string>,
  stage: SignInStage = { kind: "rest" },
  patch: Partial<AgentSignIn> = {},
): AgentSignIn {
  return {
    signsIn: true,
    hosts: [],
    card: signInCardState({ total: 4, missing }),
    perHost: false,
    stage,
    source: APEX,
    signInHost: APEX,
    shareRunning: false,
    shareFailure: null,
    shareToMissing: vi.fn(async () => {}),
    shareToHosts: vi.fn(async () => {}),
    signIn: vi.fn(async () => {}),
    cancel: vi.fn(),
    dismiss: vi.fn(),
    ...patch,
  };
}

const card = (value: AgentSignIn) => (
  <AgentSignInCard
    agent="Claude"
    instanceId={instanceId}
    signIn={value}
    onSignOutEverywhere={() => undefined}
  />
);

it("3 of 4: shares to mack only, and starts no sign-in", async () => {
  const state = signIn(["mack"]);
  await using screen = await render(card(state));
  await expect
    .element(screen.getByText("Signed in on 3 of 4 hosts. mack is missing."))
    .toBeVisible();
  await screen.getByRole("button", { name: "Share to mack" }).click();
  expect(state.shareToMissing).toHaveBeenCalledOnce();
  expect(state.signIn).not.toHaveBeenCalled();
  await screen.rerender(card(signIn(["mack", "p1"])));
  await expect.element(screen.getByRole("button", { name: "Share to 2 hosts" })).toBeVisible();
});

it("rests on the two other sentences", async () => {
  await using screen = await render(card(signIn(["apex", "mack", "macked", "p1"])));
  await expect
    .element(screen.getByText("Not signed in. Sign in once and RoboCode shares it to all 4 hosts."))
    .toBeVisible();
  await screen.rerender(card(signIn([])));
  await expect.element(screen.getByText("✓ Signed in on all 4 hosts.")).toBeVisible();
});

it("keeps the code while it is checked, and asks again when it is refused", async () => {
  const step = (phase: ProviderAuthState["phase"], message: string | null): SignInStage => ({
    kind: "flow",
    host: APEX,
    state: {
      instanceId,
      phase,
      flowId: "flow-1",
      authorizationUrl: null,
      expiresAt: null,
      message,
      interaction:
        phase === "waiting"
          ? {
              type: "code",
              id: "flow-1",
              url: "https://claude.ai/oauth/authorize?x=1",
              label: "Code from the Claude sign-in page",
            }
          : null,
    },
  });
  await using screen = await render(card(signIn(["apex"], step("waiting", null))));
  const field = screen.getByPlaceholder("Paste the code from the Claude sign-in page");
  await userEvent.fill(field, "pasted-code#state");
  await expect.element(screen.getByRole("button", { name: "Open sign-in page" })).toBeVisible();

  await screen.rerender(card(signIn(["apex"], step("verifying", "Checking code…"))));
  await expect.element(screen.getByText("Checking code…")).toBeVisible();
  await expect.element(field).toHaveValue("pasted-code#state");
  await expect.element(field).toBeDisabled();

  await screen.rerender(
    card(
      signIn(
        ["apex"],
        step(
          "waiting",
          "That code didn't work. Paste it again or open the sign-in page for a new one.",
        ),
      ),
    ),
  );
  await expect
    .element(
      screen.getByText(
        "That code didn't work. Paste it again or open the sign-in page for a new one.",
      ),
    )
    .toBeVisible();
  await expect.element(field).toHaveValue("pasted-code#state");
  await expect.element(field).toBeEnabled();
});

it("says a sign-in that did not finish in the card", async () => {
  await using screen = await render(card(signIn(["apex"], { kind: "abandoned" })));
  await expect
    .element(screen.getByText("Sign-in didn't finish. Nothing was shared."))
    .toBeVisible();
  await expect.element(screen.getByRole("button", { name: "Try again" })).toBeVisible();
});
