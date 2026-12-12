declare const __T3CODE_FLEET_PRIVATE__: boolean | undefined;

// babel inlines the flag and the minifier drops the branch not taken, so a built bundle holds exactly
// one of these strings. It is kept as a global because the minifier would fold a string that is only
// compared. scripts/verify-robocode-apk.py reads it out of the bundle to refuse a stock build.
(globalThis as { __T3CODE_BUILD_FLAVOR__?: string }).__T3CODE_BUILD_FLAVOR__ =
  typeof __T3CODE_FLEET_PRIVATE__ !== "undefined" && __T3CODE_FLEET_PRIVATE__ === true
    ? "t3code-build-flavor:fleet"
    : "t3code-build-flavor:vendor";

/** True only in a phone bundle built with the fleet flag; babel inlines the constant. */
export function isFleetBuild(): boolean {
  return typeof __T3CODE_FLEET_PRIVATE__ !== "undefined" && __T3CODE_FLEET_PRIVATE__ === true;
}
