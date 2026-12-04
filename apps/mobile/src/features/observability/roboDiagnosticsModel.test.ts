// @effect-diagnostics nodeBuiltinImport:off -- the test reads the vendored SDK schema from disk.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import { describe, expect, it } from "vite-plus/test";

import {
  FLEET_OPERATION_KIND_CODES,
  agentCode,
  commandFailureEvent,
  errorTypeOf,
  fleetOperationEvents,
  fleetOperationStartEvent,
  hostChangeEvents,
  hostOrdinals,
  hostSummary,
  signInPhaseEvent,
  stackFrames,
  uncaughtErrorEvent,
  type DiagnosticEvent,
  type HostConnection,
} from "./roboDiagnosticsModel";

const schemaSource = NodeFS.readFileSync(
  NodePath.join(
    __dirname,
    "../../../modules/t3-robo-diagnostics/android/src/main/java/ai/robo/diagnostics/DiagnosticSchema.java",
  ),
  "utf8",
);

function javaSet(name: string): ReadonlySet<string> {
  const match = new RegExp(`${name}=set\\(([^;]*)\\);`).exec(schemaSource);
  if (!match) throw new Error(`DiagnosticSchema has no ${name}`);
  return new Set([...match[1]!.matchAll(/"([^"]+)"/g)].map((item) => item[1]!));
}

const LABELS = javaSet("LABELS");
const LABEL_FIELDS = javaSet("LABEL_FIELDS");
const NUMBER_FIELDS = javaSet("NUMBER_FIELDS");
const BOOL_FIELDS = javaSet("BOOL_FIELDS");
const SYMBOL = /^[A-Za-z_$][A-Za-z0-9_.$]*$/;

/** The same checks as `DiagnosticSchema.data` and `event`, so nothing the app sends is refused. */
function expectSchemaValid(event: DiagnosticEvent) {
  expect(["state", "failure"]).toContain(event.kind);
  const entries = Object.entries(event.data);
  expect(entries.length).toBeLessThanOrEqual(16);
  for (const [key, value] of entries) {
    if (LABEL_FIELDS.has(key)) expect(LABELS.has(value as string), `${key}=${value}`).toBe(true);
    else if (NUMBER_FIELDS.has(key)) {
      expect(Number.isFinite(value)).toBe(true);
      expect(value as number).toBeGreaterThanOrEqual(0);
    } else if (BOOL_FIELDS.has(key)) expect(typeof value).toBe("boolean");
    else if (key === "errorType") expect(value).toMatch(SYMBOL);
    else if (key === "stack") {
      const frames = value as ReadonlyArray<{ class: string; method: string; line: number }>;
      expect(frames.length).toBeLessThanOrEqual(12);
      for (const frame of frames) {
        expect(Object.keys(frame).sort()).toEqual(["class", "line", "method"]);
        expect(frame.class).toMatch(SYMBOL);
        expect(frame.method).toMatch(SYMBOL);
        expect(frame.line).toBeGreaterThanOrEqual(-1);
      }
    } else throw new Error(`Unregistered diagnostic field ${key}`);
  }
  // An event is at most 1536 bytes with its envelope of ids and times.
  expect(JSON.stringify(event.data).length).toBeLessThan(1150);
}

const host = (
  environmentId: string,
  label: string,
  connectionState: HostConnection["connectionState"],
  isEnabled = true,
): HostConnection => ({ environmentId, label, isEnabled, connectionState });

describe("hosts", () => {
  const fleet = [
    host("env-p1", "p1", "connected"),
    host("env-mack", "Mack", "reconnecting"),
    host("env-apex", "apex", "connected"),
    host("env-macked", "macked", "error"),
  ];

  it("numbers hosts by name", () => {
    expect([...hostOrdinals(fleet)]).toEqual([
      ["env-apex", 1],
      ["env-mack", 2],
      ["env-macked", 3],
      ["env-p1", 4],
    ]);
  });

  it("reports each host once, then only the ones that change", () => {
    const first = hostChangeEvents(new Map(), fleet);
    expect(first.events.map((event) => [event.data.count, event.data.phase])).toEqual([
      [4, "connected"],
      [2, "reconnecting"],
      [1, "connected"],
      [3, "error"],
    ]);
    first.events.forEach(expectSchemaValid);
    const second = hostChangeEvents(first.next, [
      ...fleet.slice(0, 1),
      host("env-mack", "Mack", "connected"),
      ...fleet.slice(2),
    ]);
    expect(second.events).toEqual([
      {
        kind: "state",
        data: {
          operation: "session",
          phase: "connected",
          count: 2,
          queueDepth: 4,
          connected: true,
        },
      },
    ]);
  });

  it("summarizes the fleet for a support snapshot", () => {
    expect(hostSummary(fleet, true)).toEqual({
      operation: "snapshot",
      phase: "pending",
      count: 2,
      queueDepth: 4,
      connected: true,
    });
    expect(hostSummary(fleet, false).phase).toBe("offline");
    expect(
      hostSummary([host("a", "a", "connected"), host("b", "b", "error", false)], true).phase,
    ).toBe("ready");
    expect(hostSummary([], true).phase).toBe("none");
    expectSchemaValid({ kind: "state", data: hostSummary(fleet, true) });
  });

  it("maps every connection phase to a schema label", () => {
    for (const phase of [
      "available",
      "offline",
      "connecting",
      "reconnecting",
      "connected",
      "error",
      "unsupported",
    ] as const) {
      hostChangeEvents(new Map(), [host("x", "x", phase)]).events.forEach(expectSchemaValid);
    }
    expect(
      hostChangeEvents(new Map(), [host("x", "x", "error", false)]).events[0]?.data.phase,
    ).toBe("disabled");
  });
});

describe("fleet operations", () => {
  const ordinals = new Map([
    ["env-apex", 1],
    ["env-p1", 4],
  ]);

  it("reports host steps and the operation as they move", () => {
    const running = {
      id: "op-1",
      kind: "credential.propagate",
      phase: "running" as const,
      hosts: {
        "env-apex": { phase: "succeeded" as const },
        "env-p1": { phase: "running" as const },
      },
    };
    const first = fleetOperationEvents(running, ordinals, undefined);
    expect(first.events.map((event) => event.data)).toEqual([
      { operation: "control", phase: "complete", statusCode: 6, count: 1 },
      { operation: "control", phase: "preparing", statusCode: 6, count: 4 },
      { operation: "control", phase: "pending", statusCode: 6, count: 1, queueDepth: 2 },
    ]);
    expect(first.events.every((event) => event.operationKey === "op-1")).toBe(true);
    first.events.forEach(expectSchemaValid);

    const partial = {
      ...running,
      phase: "partial" as const,
      hosts: { ...running.hosts, "env-p1": { phase: "failed" as const, reason: "expired" } },
    };
    const done = fleetOperationEvents(partial, ordinals, first.next);
    expect(done.events.map((event) => event.data)).toEqual([
      { operation: "control", phase: "failed", outcome: "timeout", statusCode: 6, count: 4 },
      { operation: "control", phase: "error", statusCode: 6, count: 1, queueDepth: 2 },
    ]);
    done.events.forEach(expectSchemaValid);
    expect(fleetOperationEvents(partial, ordinals, done.next).events).toEqual([]);
  });

  it("codes every operation kind, and an unknown one as 0", () => {
    expect(Object.values(FLEET_OPERATION_KIND_CODES)).toEqual([
      1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12,
    ]);
    expect(fleetOperationStartEvent("future.kind", "started", "x").data.statusCode).toBe(0);
    for (const outcome of ["started", "refused", "no-approval-key", "no-host"] as const) {
      expectSchemaValid(fleetOperationStartEvent("host.add", outcome, null));
    }
  });
});

describe("sign-in", () => {
  it("codes agents by driver, with second accounts", () => {
    expect(agentCode("codex")).toBe(1);
    expect(agentCode("claudeAgent-work")).toBe(2);
    expect(agentCode("mistral")).toBe(4);
    expect(agentCode("someday")).toBe(0);
  });

  it("reports each step with the host it runs on", () => {
    for (const phase of [
      "idle",
      "starting",
      "waiting",
      "verifying",
      "succeeded",
      "failed",
      "cancelled",
    ] as const) {
      const event = signInPhaseEvent({
        instanceId: "codex",
        phase,
        flowId: "flow",
        hostOrdinal: 3,
      });
      expectSchemaValid(event);
      expect(event.operationKey).toBe("flow");
    }
    expect(
      signInPhaseEvent({ instanceId: "codex", phase: "waiting", flowId: null, hostOrdinal: 3 }),
    ).toEqual({
      kind: "state",
      data: { operation: "authorization", phase: "consent", statusCode: 1, count: 3 },
    });
  });
});

describe("failures", () => {
  it("keeps the type and never the message", () => {
    const event = commandFailureEvent({
      label: "environment-data:provider:auth-start",
      failure: Object.assign(new Error("token sk-secret expired"), { _tag: "RpcTimeout" }),
      outcomeUnknown: false,
    });
    expect(event.data).toEqual({
      operation: "authorization",
      outcome: "failed",
      errorType: "RpcTimeout",
    });
    expect(JSON.stringify(event)).not.toContain("secret");
    expect(errorTypeOf("plain text")).toBe("Error");
    expect(errorTypeOf({ _tag: "bad tag!" })).toBe("bad_tag_");
    expect(
      commandFailureEvent({
        label: "environment-data:fleet:operation-start",
        failure: null,
        outcomeUnknown: true,
      }).data,
    ).toEqual({
      operation: "control",
      outcome: "unknown",
      errorType: "Error",
    });
  });

  it("files host pairing failures under the host session", () => {
    const event = commandFailureEvent({
      label: "mobile:connection:connect-pairing-url",
      failure: Object.assign(new Error("GET http://10.0.0.2:3773 failed"), {
        _tag: "HttpClientError",
      }),
      outcomeUnknown: false,
    });
    expect(event.data).toEqual({
      operation: "session",
      outcome: "failed",
      errorType: "HttpClientError",
    });
    expect(JSON.stringify(event)).not.toContain("10.0.0.2");
    expectSchemaValid(event);
  });

  it("keeps function, file and line of JS frames", () => {
    const error = new TypeError("cannot read token abc");
    error.stack = [
      "TypeError: cannot read token abc",
      "    at renderHost (address at index.android.bundle:1:52811)",
      "    at /data/app/~~x/base.apk/assets/main.jsbundle:12:3",
      "    at anonymous (native)",
      `    at ${"x".repeat(500)} (index.android.bundle:1:9)`,
    ].join("\n");
    const event = uncaughtErrorEvent(error, true);
    expect(event.data.errorType).toBe("TypeError");
    expect(event.data.stack?.slice(0, 2)).toEqual([
      { class: "index.android.bundle", method: "renderHost", line: 1 },
      { class: "main.jsbundle", method: "anonymous", line: 12 },
    ]);
    expect(JSON.stringify(event)).not.toContain("token");
    expectSchemaValid(event);
    expect(stackFrames(undefined)).toEqual([]);
  });
});
