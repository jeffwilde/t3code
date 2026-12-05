/**
 * Whether a plan limit lasts until it resets, at the rate it has been used so far:
 * hoursLeft = pctLeft / (pctUsed / hoursElapsed), compared with the time to reset.
 */

const HOUR = 3_600_000;
/** Before this much of the window has passed, the rate says too little to forecast. */
export const FORECAST_MIN_ELAPSED_MS = 6 * HOUR;

export type UsageForecast =
  /** At this rate the limit is spent `inMs` from now, `beforeResetMs` before it resets. */
  | { readonly kind: "runs-out"; readonly inMs: number; readonly beforeResetMs: number }
  | { readonly kind: "lasts" }
  | { readonly kind: "used-up" };

export function usageForecast(input: {
  readonly usedPercent: number;
  readonly resetsAt: number | null;
  readonly windowMins: number | undefined;
  readonly now: number;
}): UsageForecast | null {
  const used = Math.max(0, Math.min(100, input.usedPercent));
  if (used >= 100) return { kind: "used-up" };
  if (input.resetsAt === null || input.windowMins === undefined) return null;
  const resetIn = input.resetsAt - input.now;
  if (resetIn <= 0) return null;
  const elapsed = input.windowMins * 60_000 - resetIn;
  if (elapsed < FORECAST_MIN_ELAPSED_MS) return null;
  if (used === 0) return { kind: "lasts" };
  const inMs = (100 - used) / (used / elapsed);
  return inMs < resetIn
    ? { kind: "runs-out", inMs, beforeResetMs: resetIn - inMs }
    : { kind: "lasts" };
}
