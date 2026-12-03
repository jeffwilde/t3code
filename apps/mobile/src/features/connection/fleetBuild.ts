declare const __T3CODE_FLEET_PRIVATE__: boolean | undefined;

/** True only in a phone bundle built with the fleet flag; babel inlines the constant. */
export function isFleetBuild(): boolean {
  return typeof __T3CODE_FLEET_PRIVATE__ !== "undefined" && __T3CODE_FLEET_PRIVATE__ === true;
}
