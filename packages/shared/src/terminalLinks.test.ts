// @effect-diagnostics nodeBuiltinImport:off - reads a captured terminal fixture.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import { describe, expect, it } from "vite-plus/test";

import { providerSignInUrl } from "./subscriptionAccounts.ts";
import { plainTerminalText, terminalLinks, wellFormedHttpsUrl } from "./terminalLinks.ts";

// `claude setup-token` (Claude Code 2.1.332) under an 80-column pty, byte for byte.
const SETUP_TOKEN = NodeFS.readFileSync(
  NodePath.join(import.meta.dirname, "fixtures/claude-setup-token-2.1.332.bin"),
  "utf8",
);
const PAGE = "https://claude.ai/oauth/authorize?IQzgfthjgx67-9OU8bpsIwLtd1kFUquFiiejg2fp-NZg";

describe("terminalLinks", () => {
  it("reads Claude's OSC 8 sign-in link exactly, and its paste prompt as words", () => {
    expect(terminalLinks(SETUP_TOKEN)).toEqual([PAGE]);
    expect(providerSignInUrl(SETUP_TOKEN)).toBe(PAGE);
    expect(plainTerminalText(SETUP_TOKEN)).toMatch(/Paste +code +here +if +prompted/);
  });

  it("never sends the escape bytes the phone received in rc11", () => {
    const live = `${PAGE}\u0007${PAGE}\u001b]8;;\u0007`;
    expect(terminalLinks(`\u001b]8;;${live}\r\n`)).toEqual([PAGE]);
    expect(wellFormedHttpsUrl(`${PAGE}\u0007https://claude.ai/x`)).toBeUndefined();
  });

  it("joins a link the terminal wrapped and waits for one still arriving", () => {
    const wrapped =
      "Open\r\nhttps://claude.ai/oauth/authorize?client_id=abc&redirect\r\n_uri=https%3A%2F%2Fx&state=s1\r\nThen paste the code\r\n";
    expect(terminalLinks(wrapped)).toEqual([
      "https://claude.ai/oauth/authorize?client_id=abc&redirect_uri=https%3A%2F%2Fx&state=s1",
    ]);
    // A code on the next line is not part of the link.
    expect(terminalLinks("https://accounts.x.ai/device\r\nABCD-1234\r\n")).toEqual([
      "https://accounts.x.ai/device",
    ]);
    expect(terminalLinks("Open https://claude.ai/oauth/auth")).toEqual([]);
    expect(terminalLinks("Open https://claude.ai/oauth/auth", { complete: true })).toEqual([
      "https://claude.ai/oauth/auth",
    ]);
  });

  it("keeps only well-formed https links", () => {
    expect(wellFormedHttpsUrl("http://claude.ai/")).toBeUndefined();
    expect(wellFormedHttpsUrl("https://user:pw@claude.ai/")).toBeUndefined();
    expect(wellFormedHttpsUrl("https://claude.ai/a).")).toBe("https://claude.ai/a");
  });
});
