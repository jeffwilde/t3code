import { requireOptionalNativeModule } from "expo";

import { isFleetBuild } from "../connection/fleetBuild";
import type { NativeRoboDiagnostics } from "./roboDiagnosticsNative";

export type { NativeRoboDiagnostics, RoboDiagnosticsStatus } from "./roboDiagnosticsNative";

// Only the RoboCode fleet build reports; Robo Apps trusts it under its catalog signer.
export const roboDiagnosticsNative: NativeRoboDiagnostics | null = isFleetBuild()
  ? requireOptionalNativeModule<NativeRoboDiagnostics>("T3RoboDiagnostics")
  : null;
