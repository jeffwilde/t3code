declare const __T3CODE_FLEET_PRIVATE__: boolean | undefined;

/** True only in a fleet desktop or web bundle built with the fleet flag. */
export const fleetPrivateWeb =
  typeof __T3CODE_FLEET_PRIVATE__ !== "undefined" && __T3CODE_FLEET_PRIVATE__ === true;
