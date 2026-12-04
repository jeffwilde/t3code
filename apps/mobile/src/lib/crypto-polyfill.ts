// Hermes has no Web Crypto. Shared code (fleet share approval, fleet attach, device streams,
// observability IDs) calls globalThis.crypto, so it is installed before anything else loads.
import { getRandomValues, randomUUID } from "expo-crypto";

type RandomSource = Pick<Crypto, "getRandomValues" | "randomUUID">;

/** Fills in what this runtime's crypto lacks; a complete native crypto is left as it is. */
export function installCryptoPolyfill(
  target: { crypto?: Partial<RandomSource> } = globalThis,
): void {
  const existing = target.crypto ?? {};
  if (typeof existing.getRandomValues === "function" && typeof existing.randomUUID === "function")
    return;
  const source: Partial<RandomSource> = {
    getRandomValues: getRandomValues as RandomSource["getRandomValues"],
    randomUUID: randomUUID as RandomSource["randomUUID"],
  };
  if (target.crypto === undefined) {
    Object.defineProperty(target, "crypto", {
      value: source,
      configurable: true,
      enumerable: false,
      writable: true,
    });
    return;
  }
  for (const key of ["getRandomValues", "randomUUID"] as const) {
    if (typeof existing[key] !== "function") Object.assign(target.crypto, { [key]: source[key] });
  }
}

installCryptoPolyfill();
