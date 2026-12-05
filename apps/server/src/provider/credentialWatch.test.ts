import { ProviderDriverKind, ProviderInstanceId, type ServerProvider } from "@t3tools/contracts";
import { assert, it } from "@effect/vitest";

import { credentialHomes, isCredentialFile } from "./credentialWatch.ts";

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
    { instanceId: ProviderInstanceId.make("codex"), home: "/home/me/.codex" },
  ]);
});
