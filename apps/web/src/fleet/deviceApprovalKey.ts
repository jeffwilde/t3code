import type { FleetDeviceKey } from "@t3tools/client-runtime/fleet";

/**
 * This browser's owner approval key: a WebCrypto P-256 key made non-extractable, so its private
 * half never leaves the browser's key store. IndexedDB keeps the `CryptoKey` itself between visits.
 */
export interface StoredApprovalKey {
  readonly privateKey: CryptoKey;
  readonly jwk: FleetDeviceKey["jwk"];
}

export interface ApprovalKeyStore {
  readonly get: () => Promise<StoredApprovalKey | null>;
  readonly put: (key: StoredApprovalKey) => Promise<void>;
}

const DATABASE_NAME = "t3code:fleet-approval";
const STORE_NAME = "keys";
const KEY_ID = "owner-approval-key";

function request<T>(open: () => IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    const pending = open();
    pending.addEventListener("success", () => resolve(pending.result));
    pending.addEventListener("error", () => reject(pending.error));
  });
}

async function withStore<T>(
  mode: IDBTransactionMode,
  use: (store: IDBObjectStore) => IDBRequest<T>,
): Promise<T> {
  const opening = indexedDB.open(DATABASE_NAME, 1);
  opening.addEventListener("upgradeneeded", () => {
    if (!opening.result.objectStoreNames.contains(STORE_NAME)) {
      opening.result.createObjectStore(STORE_NAME);
    }
  });
  const database = await request(() => opening);
  try {
    return await request(() => use(database.transaction(STORE_NAME, mode).objectStore(STORE_NAME)));
  } finally {
    database.close();
  }
}

export const indexedDbApprovalKeyStore: ApprovalKeyStore = {
  get: async () =>
    ((await withStore("readonly", (store) => store.get(KEY_ID))) as
      | StoredApprovalKey
      | undefined) ?? null,
  put: async (key) => {
    await withStore("readwrite", (store) => store.put(key, KEY_ID));
  },
};

async function generate(): Promise<StoredApprovalKey> {
  const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, [
    "sign",
    "verify",
  ]);
  const jwk = await crypto.subtle.exportKey("jwk", pair.publicKey);
  if (jwk.x === undefined || jwk.y === undefined) throw new Error("No public key coordinates.");
  return { privateKey: pair.privateKey, jwk: { kty: "EC", crv: "P-256", x: jwk.x, y: jwk.y } };
}

/** The stored key, or a new one kept on first use. */
export async function loadOrCreateDeviceApprovalKey(
  store: ApprovalKeyStore = indexedDbApprovalKeyStore,
): Promise<FleetDeviceKey> {
  let key = await store.get();
  if (key === null) {
    key = await generate();
    await store.put(key);
  }
  const { privateKey } = key;
  return {
    jwk: key.jwk,
    // WebCrypto's ECDSA signature is already the raw `r‖s` pair JWS uses.
    signBytes: async (input) =>
      new Uint8Array(
        await crypto.subtle.sign(
          { name: "ECDSA", hash: "SHA-256" },
          privateKey,
          input as Uint8Array<ArrayBuffer>,
        ),
      ),
  };
}
