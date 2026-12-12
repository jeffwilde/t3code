declare const __T3CODE_FLEET_PRIVATE__: boolean | undefined;

// babel inlines the constant, the minifier drops the branch not taken, and so exactly one of these
// strings is in a built bundle. scripts/verify-robocode-apk.py reads it to refuse a stock bundle.
const BUILD_FLAVOR =
  typeof __T3CODE_FLEET_PRIVATE__ !== "undefined" && __T3CODE_FLEET_PRIVATE__ === true
    ? "t3code-build-flavor:fleet"
    : "t3code-build-flavor:vendor";

/** True only in a phone bundle built with the fleet flag; babel inlines the constant. */
export function isFleetBuild(): boolean {
  return BUILD_FLAVOR === "t3code-build-flavor:fleet";
}
