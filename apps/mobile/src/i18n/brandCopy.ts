declare const __T3CODE_FLEET_PRIVATE__: boolean | undefined;

const VENDOR_PRODUCT = "T3 Code";
const FLEET_PRODUCT = "RoboCode";

/**
 * Fleet UI says RoboCode. Vendor copy stays T3 Code, including translated sentences.
 * The flag is a compile-time constant so this module stays free of React Native.
 * Metro inlines it from T3CODE_FLEET_NO_CLOUD; unit tests leave it unset.
 */
export function brand(text: string): string {
  const fleetPrivate =
    typeof __T3CODE_FLEET_PRIVATE__ !== "undefined" && __T3CODE_FLEET_PRIVATE__ === true;
  if (!fleetPrivate || !text.includes(VENDOR_PRODUCT)) return text;
  return text.replaceAll(VENDOR_PRODUCT, FLEET_PRODUCT);
}
