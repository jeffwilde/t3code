import { fleetPrivateBuild } from "@t3tools/shared/otelEnvironment";

const VENDOR_PRODUCT = "T3 Code";
const FLEET_PRODUCT = "RoboCode";

/** Fleet UI says RoboCode. Vendor copy stays T3 Code, including translated sentences. */
export function brand(text: string): string {
  if (!fleetPrivateBuild || !text.includes(VENDOR_PRODUCT)) return text;
  return text.replaceAll(VENDOR_PRODUCT, FLEET_PRODUCT);
}
