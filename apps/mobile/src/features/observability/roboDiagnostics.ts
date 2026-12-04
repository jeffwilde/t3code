/**
 * Robo Shared Diagnostics for RoboCode Android. Events go to the Robo Apps broker on this phone,
 * which reports them to apps.robo.ai; agents read them through Liveplane. Only the Android fleet
 * build has the native module; elsewhere nothing is recorded.
 */
import {
  commandFailureEvent,
  fleetOperationEvents,
  fleetOperationStartEvent,
  signInPhaseEvent,
  uncaughtErrorEvent,
  type DiagnosticData,
  type DiagnosticEvent,
  type FleetOperationMemory,
  type FleetOperationStartOutcome,
  type ObservedFleetOperation,
  type ProviderAuthPhase,
} from "./roboDiagnosticsModel";
import {
  roboDiagnosticsNative as native,
  type RoboDiagnosticsStatus,
} from "./roboDiagnosticsNative";

export type { RoboDiagnosticsStatus };

export const roboDiagnosticsAvailable = native !== null;

// Operation and flow ids are not UUIDs; each gets a random one so its events join up.
const operationIds = new Map<string, string>();

function randomUuid(): string {
  const bytes = new Uint8Array(16);
  if (typeof globalThis.crypto?.getRandomValues === "function") {
    globalThis.crypto.getRandomValues(bytes);
  } else {
    for (let index = 0; index < bytes.length; index += 1) {
      bytes[index] = Math.floor(Math.random() * 256);
    }
  }
  bytes[6] = (bytes[6]! & 0x0f) | 0x40;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function operationIdFor(key: string): string {
  let id = operationIds.get(key);
  if (id === undefined) {
    id = randomUuid();
    operationIds.set(key, id);
    if (operationIds.size > 64) {
      const oldest = operationIds.keys().next().value;
      if (oldest !== undefined) operationIds.delete(oldest);
    }
  }
  return id;
}

export function recordDiagnosticEvent(event: DiagnosticEvent): void {
  if (native === null) return;
  try {
    native.event(
      event.kind,
      JSON.stringify(event.data),
      event.operationKey === undefined ? null : operationIdFor(event.operationKey),
    );
  } catch {
    // Diagnostics never break the app.
  }
}

export function recordDiagnosticEvents(events: ReadonlyArray<DiagnosticEvent>): void {
  for (const event of events) recordDiagnosticEvent(event);
}

export function setDiagnosticSnapshot(data: DiagnosticData): void {
  if (native === null) return;
  try {
    native.setSnapshot(JSON.stringify(data));
  } catch {
    // Diagnostics never break the app.
  }
}

export function roboDiagnosticsStatus(): RoboDiagnosticsStatus | null {
  if (native === null) return null;
  try {
    return native.status();
  } catch {
    return null;
  }
}

/** Opens Robo Apps' support screen, where the phone's owner may start a live support session. */
export function openRoboSupport(): boolean {
  if (native === null) return false;
  try {
    return native.openSupport();
  } catch {
    return false;
  }
}

/** A support session asked for fresh state. */
export function onDiagnosticRefresh(listener: () => void): () => void {
  if (native === null) return () => {};
  const subscription = native.addListener("onRefresh", listener);
  return () => subscription.remove();
}

export function recordFleetOperationStart(
  kind: string,
  outcome: FleetOperationStartOutcome,
  operationId: string | null = null,
): void {
  recordDiagnosticEvent(fleetOperationStartEvent(kind, outcome, operationId));
}

const fleetOperationMemory = new Map<string, FleetOperationMemory>();
let hostOrdinalsNow: ReadonlyMap<string, number> = new Map();

export function setDiagnosticHostOrdinals(ordinals: ReadonlyMap<string, number>): void {
  hostOrdinalsNow = ordinals;
}

/** Reports each step an operation this phone shows has taken since it was last seen. */
export function recordFleetOperation(operation: ObservedFleetOperation): void {
  if (native === null) return;
  const { events, next } = fleetOperationEvents(
    operation,
    hostOrdinalsNow,
    fleetOperationMemory.get(operation.id),
  );
  fleetOperationMemory.set(operation.id, next);
  if (fleetOperationMemory.size > 32) {
    const oldest = fleetOperationMemory.keys().next().value;
    if (oldest !== undefined) fleetOperationMemory.delete(oldest);
  }
  recordDiagnosticEvents(events);
}

const signInMemory = new Map<string, string>();

/**
 * Reports a host's sign-in step for one agent once, however many rows on screen show it. The
 * idle state a host starts in is not reported, only steps after it.
 */
export function recordSignInPhase(input: {
  readonly environmentId: string;
  readonly instanceId: string;
  readonly phase: ProviderAuthPhase;
  readonly flowId: string | null;
}): void {
  if (native === null) return;
  const key = `${input.environmentId}/${input.instanceId}`;
  const seen = `${input.phase}/${input.flowId ?? ""}`;
  const previous = signInMemory.get(key);
  signInMemory.set(key, seen);
  if (previous === seen || (previous === undefined && input.phase === "idle")) return;
  if (signInMemory.size > 64) {
    const oldest = signInMemory.keys().next().value;
    if (oldest !== undefined) signInMemory.delete(oldest);
  }
  recordDiagnosticEvent(
    signInPhaseEvent({
      instanceId: input.instanceId,
      phase: input.phase,
      flowId: input.flowId,
      hostOrdinal: hostOrdinalsNow.get(input.environmentId) ?? 0,
    }),
  );
}

export function recordCommandFailure(input: {
  readonly label: string | undefined;
  readonly failure: unknown;
  readonly outcomeUnknown: boolean;
}): void {
  recordDiagnosticEvent(commandFailureEvent(input));
}

interface ErrorUtilsShape {
  getGlobalHandler(): ((error: unknown, isFatal?: boolean) => void) | undefined;
  setGlobalHandler(handler: (error: unknown, isFatal?: boolean) => void): void;
}

let uncaughtInstalled = false;

/** Records uncaught JS errors, then hands them to the handler that was there before. */
export function installUncaughtErrorRecorder(): void {
  if (native === null || uncaughtInstalled) return;
  const errorUtils = (globalThis as { readonly ErrorUtils?: ErrorUtilsShape }).ErrorUtils;
  if (errorUtils === undefined) return;
  uncaughtInstalled = true;
  const previous = errorUtils.getGlobalHandler();
  errorUtils.setGlobalHandler((error, isFatal) => {
    recordDiagnosticEvent(uncaughtErrorEvent(error, isFatal === true));
    previous?.(error, isFatal);
  });
}
