import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vite-plus/test";

const webview = vi.hoisted(() => ({
  start: undefined as undefined | ((request: { url: string }) => boolean),
}));

vi.mock("gt-react-native", () => ({
  useGT:
    () =>
    (strings: TemplateStringsArray, ...values: unknown[]) =>
      String.raw({ raw: strings }, ...values),
}));

vi.mock("react-native", () => ({
  Modal: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  View: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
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
  Text: ({ children }: { children?: ReactNode }) => <span>{children}</span>,
  Platform: { OS: "android" },
  StyleSheet: { absoluteFill: {} },
  TextInput: () => null,
}));

vi.mock("react-native-webview", () => ({
  WebView: (props: { onShouldStartLoadWithRequest?: (request: { url: string }) => boolean }) => {
    webview.start = props.onShouldStartLoadWithRequest;
    return <div data-webview="provider-sign-in" />;
  },
}));

import { SubscriptionSignInSheet } from "./SubscriptionSignInSheet.tsx";

const STATE = "s".repeat(32);
const CHALLENGE = "a".repeat(43);
const REDIRECT = "http://127.0.0.1:54321/auth/callback";

function authorizationUrl() {
  const url = new URL("https://auth.openai.com/api/accounts/authorize");
  url.search = new URLSearchParams({
    client_id: "dynamic_agent_client",
    response_type: "code",
    redirect_uri: REDIRECT,
    scope: "openid",
    resource: "https://api.openai.com",
    state: STATE,
    nonce: "n".repeat(32),
    code_challenge_method: "S256",
    code_challenge: CHALLENGE,
  }).toString();
  return url.toString();
}

describe("Android provider sign-in sheet", () => {
  it("returns the provider callback to the host and can cancel before it finishes", async () => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    const onComplete = vi.fn();
    const onCancel = vi.fn();
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    await act(async () => {
      root.render(
        <SubscriptionSignInSheet
          authorizationUrl={authorizationUrl()}
          onComplete={onComplete}
          onCancel={onCancel}
        />,
      );
    });
    const callback = `${REDIRECT}?code=one-time-code&state=${STATE}`;
    let allowed = true;
    act(() => {
      allowed = webview.start?.({ url: callback }) ?? true;
    });
    expect(allowed).toBe(false);
    expect(onComplete).toHaveBeenCalledWith(callback);
    expect(JSON.stringify(onComplete.mock.calls)).not.toContain("access_token");

    const button = container.querySelector("button");
    expect(button).not.toBeNull();
    act(() => {
      button?.click();
    });
    expect(onCancel).toHaveBeenCalledOnce();
    act(() => root.unmount());
    container.remove();
  });
});
