import { assert, it } from "@effect/vitest";

import {
  REDACTED,
  REDACTED_EMAIL,
  REDACTED_FACTS_MAX_ENTRIES,
  REDACTED_FACT_MAX_CHARS,
  redactFacts,
  redactText,
} from "./redact.ts";

// Fake values shaped like real credentials; none of them is live.
const FAKE_ANTHROPIC = "sk-ant-oat01-FAKEfakeFAKEfake0123456789abcdefABCDEF";
const FAKE_GITHUB = "ghp_FAKEfake0123456789FAKEfake0123456789";
const FAKE_JWT = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJmYWtlIn0.ZmFrZXNpZ25hdHVyZWZha2U";

it("removes credentials a provider prints on stderr", () => {
  const stderr = [
    `Error: request failed with Authorization: Bearer ${FAKE_ANTHROPIC}`,
    `ANTHROPIC_API_KEY=${FAKE_ANTHROPIC} claude --print`,
    `remote: https://x-access-token:${FAKE_GITHUB}@github.com/owner/repo.git`,
    `{"access_token": "${FAKE_JWT}", "expires_in": 3600}`,
    `token ${FAKE_GITHUB}`,
  ].join("\n");
  const redacted = redactText(stderr);
  for (const secret of [FAKE_ANTHROPIC, FAKE_GITHUB, FAKE_JWT]) {
    assert.notInclude(redacted, secret);
  }
  assert.include(redacted, REDACTED);
});

it("keeps versions, store paths and digests readable", () => {
  const text =
    "claude 1.0.92 at /nix/store/9m3r5lkh1x4xjq8v6q0f3s2cw1qbl7a5-claude-code-1.0.92/bin/claude, sha256 3f786850e387550fdab836ed7e6dc881de23001b";
  assert.strictEqual(redactText(text), text);
});

it("hides emails unless the installation allows them", () => {
  assert.strictEqual(redactText("signed in as pat@example.com"), `signed in as ${REDACTED_EMAIL}`);
  assert.strictEqual(
    redactText("signed in as pat@example.com", { allowEmails: true }),
    "signed in as pat@example.com",
  );
});

it("drops values under secret-named keys and caps facts", () => {
  const facts: Record<string, string> = {
    apiKey: "anything",
    authStatus: "unauthenticated",
    installed: "1.0.92",
    detail: "x".repeat(REDACTED_FACT_MAX_CHARS + 50),
  };
  for (let index = 0; index < REDACTED_FACTS_MAX_ENTRIES + 5; index += 1) {
    facts[`extra${index}`] = "value";
  }
  const redacted = redactFacts(facts);
  assert.strictEqual(redacted.apiKey, REDACTED);
  assert.strictEqual(redacted.authStatus, "unauthenticated");
  assert.strictEqual(redacted.installed, "1.0.92");
  assert.strictEqual(Array.from(redacted.detail!).length, REDACTED_FACT_MAX_CHARS);
  assert.strictEqual(Object.keys(redacted).length, REDACTED_FACTS_MAX_ENTRIES);
});
