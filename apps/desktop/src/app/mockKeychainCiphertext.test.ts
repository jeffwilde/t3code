// @effect-diagnostics nodeBuiltinImport:off -- Builds the ciphertext Chromium writes, to check it is read.
import * as NodeCrypto from "node:crypto";

import { assert, it } from "@effect/vitest";

import { decryptMockKeychainString } from "./mockKeychainCiphertext.ts";

// What Chromium's OSCrypt writes on macOS under --use-mock-keychain.
const sealWith = (password: string, plaintext: string) => {
  const key = NodeCrypto.pbkdf2Sync(password, "saltysalt", 1003, 16, "sha1");
  const cipher = NodeCrypto.createCipheriv("aes-128-cbc", key, Buffer.alloc(16, 0x20));
  return Buffer.concat([Buffer.from("v10"), cipher.update(plaintext), cipher.final()]);
};

it("reads values sealed by the mock keychain and nothing else", () => {
  assert.strictEqual(
    decryptMockKeychainString(sealWith("mock_password", '{"schemaVersion":1}')),
    '{"schemaVersion":1}',
  );
  assert.strictEqual(
    decryptMockKeychainString(sealWith("real-keychain-secret", "x".repeat(40))),
    null,
  );
  assert.strictEqual(decryptMockKeychainString(Buffer.from("plain text token")), null);
  assert.strictEqual(decryptMockKeychainString(new Uint8Array()), null);
});
