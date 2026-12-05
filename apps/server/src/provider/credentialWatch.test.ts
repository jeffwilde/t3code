import { ProviderDriverKind, ProviderInstanceId, type ServerProvider } from "@t3tools/contracts";
import { assert, it } from "@effect/vitest";

import {
  credentialExpiries,
  credentialHomes,
  isCredentialFile,
  nextExpiry,
} from "./credentialWatch.ts";

it("watches the files that hold an agent's sign-in, not every file in its home", () => {
  for (const name of ["auth.json", ".credentials.json", ".env", "credentials.json"])
    assert.isTrue(isCredentialFile(name), name);
  for (const name of ["history.jsonl", "sessions", "log.txt"])
    assert.isFalse(isCredentialFile(name), name);
});

it("watches each running agent's home, and nothing for one that is off", () => {
  const provider = (id: string, enabled: boolean): ServerProvider =>
    ({
      instanceId: ProviderInstanceId.make(id),
      driver: ProviderDriverKind.make(id),
      enabled,
      installed: true,
      runtimePaths: { homePath: `/home/me/.${id}`, shadowHomePath: null },
    }) as unknown as ServerProvider;
  assert.deepStrictEqual(credentialHomes([provider("codex", true), provider("grok", false)]), [
    { instanceId: ProviderInstanceId.make("codex"), driver: "codex", home: "/home/me/.codex" },
  ]);
});

const jwt = (exp: number) =>
  ["e30", Buffer.from(JSON.stringify({ exp })).toString("base64url"), "sig"].join(".");

it("reads when a stored token expires: Codex's JWTs and Claude's expiresAt", () => {
  const codex = JSON.stringify({
    OPENAI_API_KEY: null,
    tokens: { id_token: jwt(1_800_000_000), access_token: jwt(1_790_000_000), refresh_token: "r" },
    last_refresh: "2026-11-27T07:02:00Z",
  });
  assert.deepStrictEqual(
    [...credentialExpiries(codex)].sort(),
    [1_790_000_000_000, 1_800_000_000_000],
  );
  const claude = JSON.stringify({
    claudeAiOauth: { accessToken: "sk-ant-oat01-x", expiresAt: 1_796_500_000_000 },
  });
  assert.deepStrictEqual(credentialExpiries(claude), [1_796_500_000_000]);
  assert.deepStrictEqual(credentialExpiries("MISTRAL_API_KEY=abc"), []);
});

it("schedules the next expiry still ahead, and none once all have passed", () => {
  assert.strictEqual(nextExpiry([3_000, 1_000, 2_000], 1_500), 2_000);
  assert.isUndefined(nextExpiry([1_000], 1_500));
});
