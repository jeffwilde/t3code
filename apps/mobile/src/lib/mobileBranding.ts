import { isFleetBuild } from "../features/connection/fleetBuild";

export type MobileStageLabel = "Beta" | "Dev" | "Nightly";

export function resolveMobileStageLabel(appVariant: unknown): MobileStageLabel {
  if (appVariant === "development") return "Dev";
  if (appVariant === "preview") return "Nightly";
  return "Beta";
}

/** The app title in the header: the T3 mark and "Code", or RoboCode in a fleet build. */
export interface MobileBrandTitle {
  readonly wordmark: boolean;
  readonly text: string;
  readonly stage: MobileStageLabel | null;
}

/** T3's release stage is not RoboCode's, so a fleet production build shows no Beta badge. */
export function resolveMobileBrandTitle(
  appVariant: unknown,
  fleet: boolean = isFleetBuild(),
): MobileBrandTitle {
  const stage = resolveMobileStageLabel(appVariant);
  // oxlint-disable-next-line t3code/no-untranslated-copy -- product name
  if (!fleet) return { wordmark: true, text: "Code", stage };
  return { wordmark: false, text: "RoboCode", stage: stage === "Beta" ? null : stage };
}
