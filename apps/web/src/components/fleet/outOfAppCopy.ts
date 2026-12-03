import { msg } from "gt-react";

import { fleetPrivateWeb } from "../../fleetPrivate";
import { m } from "../../i18n/messages";

// Fleet builds never point outside the app (S3); the vendor build keeps its upstream text.

/** The pairing code field's hint for a host this client has not paired with yet. */
export function pairingCodeHint(fleet: boolean = fleetPrivateWeb): string {
  return fleet
    ? m(msg("From Sharing & access there"))
    : m(msg("From Sharing & access there, or t3 pair"));
}

/** What follows a copied provider update command; fleet builds offer no command to run. */
export function updateCommandCopiedDetail(fleet: boolean = fleetPrivateWeb): string | undefined {
  return fleet ? undefined : m(msg("Run it in a terminal when you are ready to update."));
}

/** Why triage could not start; the vendor build also names the command to run elsewhere. */
export function triageFailureDetail(
  description: string,
  command: string,
  fleet: boolean = fleetPrivateWeb,
): string {
  return fleet
    ? description
    : m(msg`${{ description }} Run ${{ command }} in a terminal on that machine instead.`);
}
