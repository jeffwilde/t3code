import * as SecureStore from "expo-secure-store";
import {
  decodeFleetPersistedGrants,
  encodeFleetPersistedGrants,
  type FleetPersistedGrant,
} from "@t3tools/shared/fleetAttach";

const KEY = "t3code.fleet.persisted-grants";

/** Recent successful pairs. A read failure leaves memory as the source for this process. */
export async function loadFleetPersistedGrants(): Promise<readonly FleetPersistedGrant[]> {
  try {
    const raw = await SecureStore.getItemAsync(KEY);
    if (raw === null || raw.length === 0) return [];
    return decodeFleetPersistedGrants(raw);
  } catch {
    return [];
  }
}

/** Write the pair ledger. The payload is environment, origin, and time. It has no tokens. */
export async function saveFleetPersistedGrants(
  records: readonly FleetPersistedGrant[],
): Promise<void> {
  try {
    await SecureStore.setItemAsync(KEY, encodeFleetPersistedGrants(records));
  } catch {
    // The in-memory ledger still covers this process.
  }
}
