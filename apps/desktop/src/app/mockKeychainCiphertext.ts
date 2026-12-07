// @effect-diagnostics nodeBuiltinImport:off -- Reads ciphertext an earlier build sealed with Chromium's mock keychain.
import * as NodeCrypto from "node:crypto";

/**
 * Fleet Mac builds run on Chromium's mock keychain unless "Use macOS Keychain" is on. The mock
 * keychain gives every app the same password, so that key is public: OSCrypt's PBKDF2 of
 * "mock_password", AES-128-CBC with a fixed IV, after a `v10` prefix. Reading and writing it here
 * lets the app move its secrets into the real keychain and back out without losing them.
 */
const PREFIX = "v10";
let key: Buffer | undefined;

function mockKey(): Buffer {
  key ??= NodeCrypto.pbkdf2Sync("mock_password", "saltysalt", 1003, 16, "sha1");
  return key;
}

/** Seal a value exactly as Chromium does under `--use-mock-keychain`, so that launch reads it. */
export function encryptMockKeychainString(plaintext: string): Uint8Array {
  const cipher = NodeCrypto.createCipheriv("aes-128-cbc", mockKey(), Buffer.alloc(16, 0x20));
  return Buffer.concat([Buffer.from(PREFIX), cipher.update(plaintext, "utf8"), cipher.final()]);
}

export function decryptMockKeychainString(ciphertext: Uint8Array): string | null {
  const bytes = Buffer.from(ciphertext.buffer, ciphertext.byteOffset, ciphertext.byteLength);
  if (bytes.byteLength <= PREFIX.length || bytes.subarray(0, PREFIX.length).toString() !== PREFIX) {
    return null;
  }
  try {
    const decipher = NodeCrypto.createDecipheriv("aes-128-cbc", mockKey(), Buffer.alloc(16, 0x20));
    const plaintext = Buffer.concat([
      decipher.update(bytes.subarray(PREFIX.length)),
      decipher.final(),
    ]);
    return new TextDecoder("utf-8", { fatal: true }).decode(plaintext);
  } catch {
    return null;
  }
}
