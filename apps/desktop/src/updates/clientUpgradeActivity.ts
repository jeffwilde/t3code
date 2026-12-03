// @effect-diagnostics globalDate:off -- Electron input handlers record the clock outside an Effect runtime.
/** No pointer or key input for this long counts as an idle window. */
export const CLIENT_UPGRADE_IDLE_AFTER_MS = 3 * 60 * 1000;

let lastInteractionMs = 0;

export function noteClientInteraction(now = Date.now()): void {
  lastInteractionMs = now;
}

/** A window that has not been used yet stays active, so a fresh launch does not replace itself. */
export function clientWindowActivity(now = Date.now()): "active" | "idle" {
  if (lastInteractionMs === 0) return "active";
  return now - lastInteractionMs >= CLIENT_UPGRADE_IDLE_AFTER_MS ? "idle" : "active";
}
