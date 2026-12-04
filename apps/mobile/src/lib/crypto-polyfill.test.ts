import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import { describe, expect, it, vi } from "vite-plus/test";

vi.mock("expo-crypto", () => ({
  getRandomValues: <T extends Uint8Array>(array: T) => array.fill(7),
  randomUUID: () => "00000000-0000-4000-8000-000000000000",
}));

import { installCryptoPolyfill } from "./crypto-polyfill";

describe("crypto polyfill", () => {
  it("gives a runtime without Web Crypto getRandomValues and randomUUID", () => {
    const runtime: { crypto?: Partial<Crypto> } = {};
    installCryptoPolyfill(runtime);
    expect(Array.from(runtime.crypto!.getRandomValues!(new Uint8Array(3)))).toEqual([7, 7, 7]);
    expect(runtime.crypto!.randomUUID!()).toBe("00000000-0000-4000-8000-000000000000");
  });

  it("keeps a complete native crypto and fills in only what is missing", () => {
    const native = { getRandomValues: vi.fn(), randomUUID: vi.fn() };
    const complete = { crypto: native as Partial<Crypto> };
    installCryptoPolyfill(complete);
    expect(complete.crypto).toBe(native);
    const partial: { crypto?: Partial<Crypto> } = { crypto: { getRandomValues: vi.fn() as never } };
    installCryptoPolyfill(partial);
    expect(partial.crypto!.randomUUID!()).toBe("00000000-0000-4000-8000-000000000000");
  });

  it("is the first thing the app entry loads", () => {
    const entry = NodeFS.readFileSync(NodePath.join(import.meta.dirname, "../../index.ts"), "utf8");
    const imports = [...entry.matchAll(/^import\s+(?:[^"']+from\s+)?["']([^"']+)["']/gm)].map(
      (match) => match[1],
    );
    expect(imports[0]).toBe("./src/lib/crypto-polyfill");
  });
});
