import { describe, expect, it } from "vite-plus/test";

import { isProviderAuthFailureText } from "./failure.ts";

describe("isProviderAuthFailureText", () => {
  it.each([
    "unexpected status 401 Unauthorized: Missing bearer or basic authentication in header",
    "OAuth token has expired. Please obtain a new token or refresh your existing token.",
    "Invalid API key · Please run /login",
    "You are not logged in. Run `codex login`.",
    '{"type":"error","error":{"type":"authentication_error","message":"invalid x-api-key"}}',
    "Your refresh token has expired; sign in again.",
    "Error: token_expired",
  ])("reads %s as a sign-in failure", (text) => {
    expect(isProviderAuthFailureText(text)).toBe(true);
  });

  it.each([
    "You've hit your usage limit. Try again at 5pm.",
    "Rate limit reached for gpt-6 (429)",
    "Permission denied: the tool needs approval",
    "Network error: ECONNRESET",
    "Timed out while checking Codex app-server provider status.",
    "Context window of 4010 tokens exceeded",
    undefined,
  ])("does not read %s as one", (text) => {
    expect(isProviderAuthFailureText(text)).toBe(false);
  });
});
