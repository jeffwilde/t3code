import type { FleetClient } from "./fleetClient";

/**
 * The app's fleet client. Null until the headless layer supplies a `FleetRpc` over the app's
 * environment connections and an approval signer (W9); the fleet screens then show the hosts and
 * agents this client already sees, without fleet-wide actions.
 */
export function appFleetClient(): FleetClient | null {
  return null;
}
