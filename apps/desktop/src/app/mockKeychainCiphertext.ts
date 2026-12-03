// @effect-diagnostics nodeBuiltinImport:off -- Reads ciphertext an earlier build sealed with Chromium's mock keychain.
import * as NodeCrypto from "node:crypto";

/**
 * Fleet builds from 3.0.0-rc.3 sealed secrets with `--use-mock-keychain`. Chromium's mock macOS
 * keychain gives every app the same password, so that key is public: OSCrypt's PBKDF2 of
 * "mock_password", AES-128-CBC with a fixed IV, after a `v10` prefix. Reading such a value lets
 * the app reseal it under the real keychain instead of discarding it.
 */
const PREFIX = "v10";
let key: Buffer | undefined;

export function decryptMockKeychainString(ciphertext: Uint8Array): string | null {
  const bytes = Buffer.from(ciphertext.buffer, ciphertext.byteOffset, ciphertext.byteLength);
  if (bytes.byteLength <= PREFIX.length || bytes.subarray(0, PREFIX.length).toString() !== PREFIX) {
    return null;
  }
  key ??= NodeCrypto.pbkdf2Sync("mock_password", "saltysalt", 1003, 16, "sha1");
  try {
    const decipher = NodeCrypto.createDecipheriv("aes-128-cbc", key, Buffer.alloc(16, 0x20));
    const plaintext = Buffer.concat([
      decipher.update(bytes.subarray(PREFIX.length)),
      decipher.final(),
    ]);
    return new TextDecoder("utf-8", { fatal: true }).decode(plaintext);
  } catch {
    return null;
  }
}
