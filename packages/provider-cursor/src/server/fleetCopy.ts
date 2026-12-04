import { fleetPrivateBuild } from "@t3tools/shared/otelEnvironment";

/**
 * Fleet builds never send the user out of the app (no environment edits, server logs or account
 * changes elsewhere): each upstream text that does is stated as a fact instead, and the screen that
 * shows it offers the in-app action. Vendor builds keep upstream's text.
 */
export const FLEET_COPY: Readonly<Record<string, string>> = {
  "Sign in with Cursor or add CURSOR_API_KEY in provider settings.":
    "Cursor is signed out on this host.",
  "Cursor SDK catalog request failed. Check server logs for details.":
    "Cursor could not load its model list.",
  "Cursor sign-in expired or was rejected. Sign in again in provider settings.":
    "The Cursor sign-in expired or was rejected.",
  "Cursor SDK authentication failed. Check CURSOR_API_KEY.":
    "Cursor rejected the API key in this connection's settings.",
  "Cursor needs a paid plan to run in T3 Code. Upgrade this account or sign in with a different one.":
    "This Cursor account has no paid plan, which Cursor needs here.",
  "Cursor needs a paid plan to run in T3 Code. Upgrade the account that owns CURSOR_API_KEY or use a key from a paid account.":
    "The account that owns this connection's Cursor API key has no paid plan, which Cursor needs here.",
  "Your Cursor team's MCP policy blocks T3 Code's MCP server, so Cursor runs in this thread without T3 Code tools such as delegation, thread tools, and device control. A Cursor team admin can allow the t3-code server.":
    "Your Cursor team's MCP policy blocks T3 Code's MCP server, so Cursor runs in this thread without T3 Code tools such as delegation, thread tools, and device control.",
};

export const fleetCopy = (text: string): string =>
  fleetPrivateBuild ? (FLEET_COPY[text] ?? text) : text;

export const fleetCopyOptional = <T extends string | null | undefined>(text: T): T =>
  (typeof text === "string" ? fleetCopy(text) : text) as T;
