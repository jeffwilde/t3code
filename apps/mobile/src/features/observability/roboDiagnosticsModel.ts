/**
 * Maps RoboCode state onto the Robo Shared Diagnostics schema (SDK 0.1.0): fixed labels and finite
 * numbers only, so no host name, message or token can be sent. Hosts are numbered and kinds coded;
 * nixfig AGENTS.md ("App debug information") documents the codes. Keep both in step.
 */
import type { EnvironmentConnectionPhase } from "@t3tools/client-runtime/connection";
import type {
  FleetOperationHostPhase,
  FleetOperationHostReason,
  FleetOperationKind,
  FleetOperationPhase,
} from "@t3tools/contracts";

/** Values of the schema's `operation`, `phase` and `outcome` fields that this app uses. */
export type DiagnosticLabel =
  | "authorization"
  | "available"
  | "cancelled"
  | "complete"
  | "connected"
  | "connecting"
  | "consent"
  | "control"
  | "denied"
  | "disabled"
  | "disconnected"
  | "error"
  | "failed"
  | "none"
  | "offline"
  | "pending"
  | "permission"
  | "preparing"
  | "ready"
  | "reconnecting"
  | "session"
  | "snapshot"
  | "stopped"
  | "success"
  | "timeout"
  | "unavailable"
  | "unknown";

export interface DiagnosticData {
  readonly operation?: DiagnosticLabel;
  readonly phase?: DiagnosticLabel;
  readonly outcome?: DiagnosticLabel;
  readonly count?: number;
  readonly queueDepth?: number;
  readonly statusCode?: number;
  readonly ageMs?: number;
  readonly durationMs?: number;
  readonly connected?: boolean;
  readonly errorType?: string;
  readonly stack?: ReadonlyArray<{
    readonly class: string;
    readonly method: string;
    readonly line: number;
  }>;
}

export interface DiagnosticEvent {
  readonly kind: "state" | "failure";
  readonly data: DiagnosticData;
  /** Joins events of one fleet operation or sign-in flow. */
  readonly operationKey?: string;
}

export interface HostConnection {
  readonly environmentId: string;
  readonly label: string;
  readonly isEnabled: boolean;
  readonly connectionState: EnvironmentConnectionPhase;
}

export function hostPhaseLabel(host: HostConnection): DiagnosticLabel {
  if (!host.isEnabled) return "disabled";
  switch (host.connectionState) {
    case "available":
      return "available";
    case "offline":
      return "offline";
    case "connecting":
      return "connecting";
    case "reconnecting":
      return "reconnecting";
    case "connected":
      return "connected";
    case "error":
      return "error";
    case "unsupported":
      return "unavailable";
  }
}

/**
 * Host numbers: 1-based positions of the hosts sorted by name, the order an agent can rebuild from
 * the fleet's host names (apex, mack, macked, p1 → 1, 2, 3, 4).
 */
export function hostOrdinals(hosts: ReadonlyArray<HostConnection>): ReadonlyMap<string, number> {
  const sorted = [...hosts].sort(
    (left, right) =>
      left.label.toLowerCase().localeCompare(right.label.toLowerCase(), "en") ||
      left.environmentId.localeCompare(right.environmentId, "en"),
  );
  return new Map(sorted.map((host, index) => [host.environmentId, index + 1]));
}

/** One event per host whose state differs from `previous`; `previous` maps id to phase label. */
export function hostChangeEvents(
  previous: ReadonlyMap<string, DiagnosticLabel>,
  hosts: ReadonlyArray<HostConnection>,
): {
  readonly events: ReadonlyArray<DiagnosticEvent>;
  readonly next: Map<string, DiagnosticLabel>;
} {
  const ordinals = hostOrdinals(hosts);
  const next = new Map<string, DiagnosticLabel>();
  const events: Array<DiagnosticEvent> = [];
  for (const host of hosts) {
    const phase = hostPhaseLabel(host);
    next.set(host.environmentId, phase);
    if (previous.get(host.environmentId) === phase) continue;
    events.push({
      kind: "state",
      data: {
        operation: "session",
        phase,
        count: ordinals.get(host.environmentId) ?? 0,
        queueDepth: hosts.length,
        connected: phase === "connected",
      },
    });
  }
  return { events, next };
}

/** The app snapshot a support session reads: how many hosts are connected, of how many. */
export function hostSummary(
  hosts: ReadonlyArray<HostConnection>,
  networkOnline: boolean,
): DiagnosticData {
  const enabled = hosts.filter((host) => host.isEnabled);
  const connected = enabled.filter((host) => host.connectionState === "connected").length;
  const phase: DiagnosticLabel =
    enabled.length === 0
      ? "none"
      : connected === enabled.length
        ? "ready"
        : !networkOnline
          ? "offline"
          : connected === 0
            ? "disconnected"
            : "pending";
  return {
    operation: "snapshot",
    phase,
    count: connected,
    queueDepth: enabled.length,
    connected: networkOnline,
  };
}

/** Position in the contract's `FleetOperationKind` list; 0 for a kind a newer host added. */
export const FLEET_OPERATION_KIND_CODES: Readonly<Record<FleetOperationKind, number>> = {
  "agent.enable": 1,
  "agent.disable": 2,
  "agent.configure": 3,
  "settings.change": 4,
  "route.setup": 5,
  "credential.propagate": 6,
  "credential.rotate": 7,
  "config.change-request": 8,
  "host.add": 9,
  "host.remove": 10,
  "policy.change": 11,
  "credential.revoke": 12,
};

export function fleetOperationKindCode(kind: string): number {
  return (FLEET_OPERATION_KIND_CODES as Record<string, number>)[kind] ?? 0;
}

const OPERATION_PHASE: Readonly<Record<FleetOperationPhase, DiagnosticLabel>> = {
  running: "pending",
  succeeded: "complete",
  partial: "error",
  failed: "failed",
  cancelled: "cancelled",
};

const HOST_STEP_PHASE: Readonly<Record<FleetOperationHostPhase, DiagnosticLabel>> = {
  pending: "pending",
  running: "preparing",
  succeeded: "complete",
  failed: "failed",
  skipped: "stopped",
  "needs-user": "consent",
};

const HOST_STEP_REASON: Readonly<Record<FleetOperationHostReason, DiagnosticLabel>> = {
  "unknown-approver": "denied",
  "insufficient-scope": "permission",
  expired: "timeout",
  superseded: "cancelled",
  "identity-changed": "authorization",
  "credential-locked-by-policy": "disabled",
};

export interface ObservedFleetOperation {
  readonly id: string;
  readonly kind: string;
  readonly phase: FleetOperationPhase;
  readonly hosts: Readonly<
    Record<string, { readonly phase: FleetOperationHostPhase; readonly reason?: string }>
  >;
}

/** What was last reported for one operation: its phase and each host step's phase and reason. */
export type FleetOperationMemory = ReadonlyMap<string, string>;

/**
 * Events for what changed in an operation since `previous`: one per host step that moved, then one
 * for the operation when its own phase moved. Host numbers follow `ordinals` (see `hostOrdinals`).
 */
export function fleetOperationEvents(
  operation: ObservedFleetOperation,
  ordinals: ReadonlyMap<string, number>,
  previous: FleetOperationMemory | undefined,
): { readonly events: ReadonlyArray<DiagnosticEvent>; readonly next: FleetOperationMemory } {
  const statusCode = fleetOperationKindCode(operation.kind);
  const next = new Map<string, string>();
  const events: Array<DiagnosticEvent> = [];
  const steps = Object.entries(operation.hosts);
  for (const [environmentId, step] of steps) {
    const reason = (HOST_STEP_REASON as Record<string, DiagnosticLabel | undefined>)[
      step.reason ?? ""
    ];
    const key = `${step.phase}/${step.reason ?? ""}`;
    next.set(environmentId, key);
    if (previous?.get(environmentId) === key) continue;
    events.push({
      kind: "state",
      operationKey: operation.id,
      data: {
        operation: "control",
        phase: HOST_STEP_PHASE[step.phase] ?? "unknown",
        ...(reason ? { outcome: reason } : {}),
        statusCode,
        count: ordinals.get(environmentId) ?? 0,
      },
    });
  }
  next.set("", operation.phase);
  if (previous?.get("") !== operation.phase) {
    events.push({
      kind: "state",
      operationKey: operation.id,
      data: {
        operation: "control",
        phase: OPERATION_PHASE[operation.phase] ?? "unknown",
        statusCode,
        count: steps.filter(([, step]) => step.phase === "succeeded").length,
        queueDepth: steps.length,
      },
    });
  }
  return { events, next };
}

export type FleetOperationStartOutcome = "started" | "refused" | "no-approval-key" | "no-host";

export function fleetOperationStartEvent(
  kind: string,
  outcome: FleetOperationStartOutcome,
  operationId: string | null,
): DiagnosticEvent {
  return {
    kind: "state",
    ...(operationId ? { operationKey: operationId } : {}),
    data: {
      operation: "control",
      phase: "preparing",
      outcome:
        outcome === "started"
          ? "success"
          : outcome === "refused"
            ? "failed"
            : outcome === "no-approval-key"
              ? "denied"
              : "unavailable",
      statusCode: fleetOperationKindCode(kind),
    },
  };
}

/** Agent codes by provider driver; 0 for any other agent. */
export const AGENT_CODES: ReadonlyArray<readonly [driver: string, code: number]> = [
  ["codex", 1],
  ["claudeAgent", 2],
  ["cursor", 3],
  ["mistral", 4],
  ["grok", 5],
  ["opencode", 6],
  ["kiro", 7],
  ["muse", 8],
  ["pi", 9],
  ["fx", 10],
  ["antigravity", 11],
  ["acpRegistry", 12],
];

/** An instance id is its driver, or the driver and a suffix for a second account. */
export function agentCode(instanceId: string): number {
  for (const [driver, code] of AGENT_CODES) {
    if (instanceId === driver || instanceId.startsWith(`${driver}-`)) return code;
  }
  return 0;
}

export type ProviderAuthPhase =
  | "idle"
  | "starting"
  | "waiting"
  | "verifying"
  | "succeeded"
  | "failed"
  | "cancelled";

const SIGN_IN_PHASE: Readonly<Record<ProviderAuthPhase, DiagnosticLabel>> = {
  idle: "none",
  starting: "preparing",
  waiting: "consent",
  verifying: "pending",
  succeeded: "complete",
  failed: "failed",
  cancelled: "cancelled",
};

/** A sign-in's step on the host that runs it (`hostOrdinal`, see `hostOrdinals`). */
export function signInPhaseEvent(input: {
  readonly instanceId: string;
  readonly phase: ProviderAuthPhase;
  readonly flowId: string | null;
  readonly hostOrdinal: number;
}): DiagnosticEvent {
  return {
    kind: "state",
    ...(input.flowId ? { operationKey: input.flowId } : {}),
    data: {
      operation: "authorization",
      phase: SIGN_IN_PHASE[input.phase] ?? "unknown",
      statusCode: agentCode(input.instanceId),
      count: input.hostOrdinal,
    },
  };
}

const SYMBOL = /^[A-Za-z_$][A-Za-z0-9_.$]*$/;

/** A schema symbol: an identifier with dots, at most 200 characters, or null. */
export function diagnosticSymbol(value: string): string | null {
  const cleaned = value
    .trim()
    .replace(/[^A-Za-z0-9_.$]/g, "_")
    .replace(/^[^A-Za-z_$]+/, "")
    .slice(0, 200);
  return SYMBOL.test(cleaned) ? cleaned : null;
}

/** The failure's type, never its message: a tagged error's tag, else its class name. */
export function errorTypeOf(failure: unknown): string {
  if (typeof failure === "object" && failure !== null) {
    const tag = (failure as { readonly _tag?: unknown })._tag;
    if (typeof tag === "string") {
      const symbol = diagnosticSymbol(tag);
      if (symbol) return symbol;
    }
    const name = (failure as { readonly name?: unknown }).name;
    if (typeof name === "string") {
      const symbol = diagnosticSymbol(name);
      if (symbol) return symbol;
    }
    const constructorName = (failure as { readonly constructor?: { readonly name?: unknown } })
      .constructor?.name;
    if (typeof constructorName === "string") {
      const symbol = diagnosticSymbol(constructorName);
      if (symbol && symbol !== "Object") return symbol;
    }
  }
  // oxlint-disable-next-line t3code/no-untranslated-copy -- a schema type symbol, never shown
  return "Error";
}

const FRAME = /^\s*at\s+(?:(.+?)\s+\()?(?:address at\s+)?([^()]*?):(\d+):\d+\)?\s*$/;

/** Function, file and line of up to eight JS stack frames; paths and messages are dropped. */
export function stackFrames(
  stack: string | undefined,
): ReadonlyArray<{ readonly class: string; readonly method: string; readonly line: number }> {
  if (!stack) return [];
  const frames: Array<{ class: string; method: string; line: number }> = [];
  for (const raw of stack.split("\n")) {
    const match = FRAME.exec(raw);
    if (!match) continue;
    const file = (match[2] ?? "").split(/[\\/]/).pop() ?? "";
    const method = (diagnosticSymbol(match[1] ?? "anonymous") ?? "anonymous").slice(0, 80);
    const fileSymbol = (diagnosticSymbol(file) ?? "js").slice(0, 80);
    frames.push({ class: fileSymbol, method, line: Number.parseInt(match[3] ?? "-1", 10) });
    // An event is at most 1536 bytes; leave room for the rest of it, as the SDK does.
    if (JSON.stringify(frames).length > 1000) {
      frames.pop();
      break;
    }
    if (frames.length >= 8) break;
  }
  return frames;
}

/** Which part of the app a command belongs to, from its label. */
export function commandArea(label: string | undefined): DiagnosticLabel {
  if (!label) return "unknown";
  if (label.includes(":fleet:")) return "control";
  if (label.includes(":provider:auth")) return "authorization";
  if (label.includes(":connection:")) return "session";
  return "unknown";
}

export function commandFailureEvent(input: {
  readonly label: string | undefined;
  readonly failure: unknown;
  readonly outcomeUnknown: boolean;
}): DiagnosticEvent {
  return {
    kind: "failure",
    data: {
      operation: commandArea(input.label),
      outcome: input.outcomeUnknown ? "unknown" : "failed",
      errorType: errorTypeOf(input.failure),
    },
  };
}

export function uncaughtErrorEvent(error: unknown, fatal: boolean): DiagnosticEvent {
  const stack =
    typeof error === "object" && error !== null
      ? (error as { readonly stack?: unknown }).stack
      : undefined;
  return {
    kind: "failure",
    data: {
      operation: "unknown",
      outcome: fatal ? "failed" : "error",
      errorType: errorTypeOf(error),
      stack: stackFrames(typeof stack === "string" ? stack : undefined),
    },
  };
}
