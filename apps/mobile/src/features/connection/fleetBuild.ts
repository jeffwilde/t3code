declare const __T3CODE_FLEET_PRIVATE__: boolean | undefined;

/**
 * True only in a phone bundle built with the fleet flag; babel inlines the constant. The minifier
 * then drops the string of the branch not taken, so exactly one build-flavor string is in a built
 * bundle; scripts/verify-robocode-apk.py reads it to refuse a stock bundle.
 */
export function isFleetBuild(): boolean {
  const flavor =
    typeof __T3CODE_FLEET_PRIVATE__ !== "undefined" && __T3CODE_FLEET_PRIVATE__ === true
      ? "t3code-build-flavor:fleet"
      : "t3code-build-flavor:vendor";
  return flavor === "t3code-build-flavor:fleet";
}
