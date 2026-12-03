import { describe, expect, it } from "@effect/vitest";

import { pendingMessageCaption, presentCachedThreadActivity } from "./cached-thread-activity";
import { createPendingTurnAppender, appendPendingThreadMessages } from "./pending-thread-feed";
import { CommandId, EnvironmentId, MessageId, ThreadId } from "@t3tools/contracts";
import type { QueuedThreadMessage } from "../../state/thread-outbox-model";

const running = {
  activeWorkStartedAt: "2026-08-28T00:00:00.000Z",
  runlessWorkActive: true,
  interruptible: true,
  runStatus: "running",
  environmentLabel: "Apex",
  awaitingApproval: false,
} as const;

describe("cached thread activity while the environment cannot report progress", () => {
  it("keeps a connected live run and its stop control", () => {
    expect(
      presentCachedThreadActivity({
        ...running,
        connectionState: "connected",
        detailStatus: "live",
      }),
    ).toMatchObject({
      authoritative: true,
      primaryLabel: null,
      activeWorkStartedAt: running.activeWorkStartedAt,
      runlessWorkActive: true,
      interruptible: true,
      runStatus: "running",
    });
  });

  it.each([
    ["connecting", "cached"],
    ["reconnecting", "cached"],
    ["reconnecting", "synchronizing"],
  ] as const)(
    "makes Reconnecting primary while %s and detail is %s",
    (connectionState, detailStatus) => {
      expect(
        presentCachedThreadActivity({
          ...running,
          connectionState,
          detailStatus,
          connectionError: "The private route closed",
        }),
      ).toMatchObject({
        authoritative: false,
        primaryLabel: "Reconnecting",
        activeWorkStartedAt: null,
        runlessWorkActive: false,
        interruptible: false,
        runStatus: "running",
      });
    },
  );

  it.each(["offline", "error", "available", "unsupported"] as const)(
    "names the environment while %s",
    (connectionState) => {
      const presented = presentCachedThreadActivity({
        ...running,
        connectionState,
        detailStatus: "cached",
      });
      expect(presented.primaryLabel).toBe("Disconnected from Apex");
      expect(presented.activeWorkStartedAt).toBeNull();
      expect(presented.interruptible).toBe(false);
      expect(presented.runStatus).toBe("running");
    },
  );

  it("shows the settled run once a fresh live projection replaces the cached one", () => {
    expect(
      presentCachedThreadActivity({
        ...running,
        activeWorkStartedAt: null,
        runlessWorkActive: false,
        interruptible: false,
        runStatus: "completed",
        connectionState: "connected",
        detailStatus: "live",
      }),
    ).toMatchObject({
      authoritative: true,
      primaryLabel: null,
      activeWorkStartedAt: null,
      runlessWorkActive: false,
      interruptible: false,
      runStatus: "completed",
    });
  });

  it("hides the cached run after the socket returns until a fresh projection", () => {
    expect(
      presentCachedThreadActivity({
        ...running,
        connectionState: "connected",
        detailStatus: "synchronizing",
      }),
    ).toMatchObject({
      authoritative: false,
      primaryLabel: null,
      activeWorkStartedAt: null,
      runlessWorkActive: false,
      interruptible: false,
      runStatus: "running",
    });
    expect(
      presentCachedThreadActivity({
        ...running,
        connectionState: "connected",
        detailStatus: "cached",
      }).authoritative,
    ).toBe(false);
  });

  it("keeps device approval ahead of the disconnect label and still hides cached work", () => {
    expect(
      presentCachedThreadActivity({
        ...running,
        connectionState: "reconnecting",
        detailStatus: "cached",
        awaitingApproval: true,
      }),
    ).toMatchObject({
      authoritative: false,
      primaryLabel: "Awaiting device approval",
      activeWorkStartedAt: null,
      runStatus: "running",
    });
  });

  it("keeps a server-queued turn distinct from a message that never left the phone", () => {
    const queued = presentCachedThreadActivity({
      ...running,
      runStatus: "queued",
      interruptible: false,
      connectionState: "offline",
      detailStatus: "cached",
    });
    expect(queued.runStatus).toBe("queued");
    expect(queued.activeWorkStartedAt).toBeNull();
    expect(pendingMessageCaption({ acknowledged: true, deliverable: false })).toBeNull();
    expect(pendingMessageCaption({ acknowledged: false, deliverable: false })).toBe(
      "Waiting for connection",
    );
    expect(pendingMessageCaption({ acknowledged: false, deliverable: true })).toBe("Pending");
    expect(pendingMessageCaption({ acknowledged: true, deliverable: true })).toBeNull();
  });
});

describe("the disconnected thread scenarios from the report, with sanitized fixtures", () => {
  // One thread followed through the reported sequence. Only the connection and the
  // projection freshness change; the cached run fields stay as the last snapshot left them.
  const cachedRunningSnapshot = {
    ...running,
    environmentLabel: "Sample Host",
    runlessWorkActive: false,
  } as const;

  it("connected live activity: shows Working, Thinking and the stop control", () => {
    const presented = presentCachedThreadActivity({
      ...cachedRunningSnapshot,
      connectionState: "connected",
      detailStatus: "live",
    });
    expect(presented).toEqual({
      authoritative: true,
      primaryLabel: null,
      activeWorkStartedAt: cachedRunningSnapshot.activeWorkStartedAt,
      runlessWorkActive: false,
      interruptible: true,
      runStatus: "running",
    });
  });

  it("disconnect after a running snapshot: hides stale Working, Thinking and stop, and names the environment", () => {
    const presented = presentCachedThreadActivity({
      ...cachedRunningSnapshot,
      runlessWorkActive: true,
      connectionState: "error",
      detailStatus: "cached",
      connectionError: "The private route closed",
    });
    expect(presented).toEqual({
      authoritative: false,
      primaryLabel: "Disconnected from Sample Host",
      // The Working timer and the Thinking row both key off these two fields.
      activeWorkStartedAt: null,
      runlessWorkActive: false,
      // The stop control keys off this one.
      interruptible: false,
      // The run is not assumed interrupted: its stored status is left alone.
      runStatus: "running",
    });
  });

  it("disconnect after a running snapshot: falls back to a generic name without an environment label", () => {
    expect(
      presentCachedThreadActivity({
        ...cachedRunningSnapshot,
        environmentLabel: null,
        connectionState: "offline",
        detailStatus: "cached",
      }).primaryLabel,
    ).toBe("Disconnected from Environment");
  });

  it("attempting to connect: says Reconnecting and never Retrying connection, even with a retry error", () => {
    for (const connectionError of [null, "The private route closed"]) {
      const presented = presentCachedThreadActivity({
        ...cachedRunningSnapshot,
        connectionState: "connecting",
        detailStatus: "cached",
        connectionError,
      });
      expect(presented.primaryLabel).toBe("Reconnecting");
      expect(presented.authoritative).toBe(false);
      expect(presented.activeWorkStartedAt).toBeNull();
      expect(presented.interruptible).toBe(false);
    }
  });

  it("transient reconnect: hides cached work for the whole drop, however short", () => {
    const states = [
      ["connected", "live"],
      ["reconnecting", "live"],
      ["reconnecting", "cached"],
      ["connected", "synchronizing"],
      ["connected", "live"],
    ] as const;
    expect(
      states.map(([connectionState, detailStatus]) => {
        const presented = presentCachedThreadActivity({
          ...cachedRunningSnapshot,
          connectionState,
          detailStatus,
        });
        return [presented.primaryLabel, presented.activeWorkStartedAt !== null];
      }),
    ).toEqual([
      [null, true],
      ["Reconnecting", false],
      ["Reconnecting", false],
      [null, false],
      [null, true],
    ]);
  });

  it("device offline: names the environment and offers no stop control", () => {
    const presented = presentCachedThreadActivity({
      ...cachedRunningSnapshot,
      connectionState: "offline",
      detailStatus: "cached",
    });
    expect(presented).toMatchObject({
      authoritative: false,
      primaryLabel: "Disconnected from Sample Host",
      activeWorkStartedAt: null,
      runlessWorkActive: false,
      interruptible: false,
    });
  });

  it("reconnect with the old snapshot: the returned socket alone does not revive cached work", () => {
    for (const detailStatus of ["cached", "synchronizing", "empty"] as const) {
      expect(
        presentCachedThreadActivity({
          ...cachedRunningSnapshot,
          connectionState: "connected",
          detailStatus,
        }),
      ).toEqual({
        authoritative: false,
        // The header's own sync label covers this window.
        primaryLabel: null,
        activeWorkStartedAt: null,
        runlessWorkActive: false,
        interruptible: false,
        runStatus: "running",
      });
    }
  });

  it("settled replacement: the fresh projection's completed run is shown as it arrived", () => {
    const presented = presentCachedThreadActivity({
      ...cachedRunningSnapshot,
      activeWorkStartedAt: null,
      interruptible: false,
      runStatus: "completed",
      connectionState: "connected",
      detailStatus: "live",
    });
    expect(presented).toEqual({
      authoritative: true,
      primaryLabel: null,
      activeWorkStartedAt: null,
      runlessWorkActive: false,
      interruptible: false,
      runStatus: "completed",
    });
  });

  it("settled replacement: a run still going on the server is shown again after the sync", () => {
    expect(
      presentCachedThreadActivity({
        ...cachedRunningSnapshot,
        connectionState: "connected",
        detailStatus: "live",
      }),
    ).toMatchObject({
      authoritative: true,
      activeWorkStartedAt: cachedRunningSnapshot.activeWorkStartedAt,
      interruptible: true,
    });
  });

  it("locally unsent message: reads Waiting for connection until the route is back, then Pending", () => {
    const unsent = { acknowledged: false } as const;
    expect(pendingMessageCaption({ ...unsent, deliverable: false })).toBe("Waiting for connection");
    expect(pendingMessageCaption({ ...unsent, deliverable: true })).toBe("Pending");
    // Once the server has it, the caption gives way to the timestamp in either state.
    expect(pendingMessageCaption({ acknowledged: true, deliverable: false })).toBeNull();
    expect(pendingMessageCaption({ acknowledged: true, deliverable: true })).toBeNull();
  });
});

describe("pending delivery while disconnected", () => {
  const pending = (id: string): QueuedThreadMessage => ({
    environmentId: EnvironmentId.make("env"),
    threadId: ThreadId.make("thread"),
    messageId: MessageId.make(id),
    commandId: CommandId.make(id),
    text: id,
    attachments: [],
    createdAt: "2026-09-06T10:00:00.000Z",
  });

  it("does not invent Sending or Starting, or a second copy, while delivery is blocked", () => {
    const appendTurn = createPendingTurnAppender();
    const sent = appendPendingThreadMessages([], [], [pending("sent")]);
    expect(appendTurn(sent, { zen: false, deliverable: false }).map((entry) => entry.id)).toEqual([
      "sent",
    ]);
    const accepted = sent.map((entry) => ({ ...entry, acknowledged: true }));
    expect(
      appendTurn(accepted, { zen: false, deliverable: false }).map((entry) => entry.id),
    ).toEqual(["sent"]);
    expect(appendTurn(sent, { zen: false }).at(-1)).toMatchObject({ label: "Sending…" });
    expect(appendTurn(accepted, { zen: true }).at(-1)).toMatchObject({ label: "Starting…" });
    const echoed = { ...sent[0]!, pendingMessage: undefined, acknowledged: undefined };
    expect(appendPendingThreadMessages([echoed], [echoed], [pending("sent")])).toEqual([echoed]);
  });

  it("keeps the unsent message in the outbox row, once, across the drop and the resync", () => {
    const appendTurn = createPendingTurnAppender();
    const history = appendPendingThreadMessages([], [], []);
    // Composed while disconnected: one row, flagged as a pending outbox message.
    const queued = appendPendingThreadMessages(history, history, [pending("unsent")]);
    const offline = appendTurn(queued, { zen: false, deliverable: false });
    expect(offline.map((entry) => entry.id)).toEqual(["unsent"]);
    expect(offline[0]).toMatchObject({ pendingMessage: { text: "unsent" } });
    expect(offline[0]).not.toHaveProperty("acknowledged", true);
    // Route restored, outbox not flushed yet: the same row, now followed by Sending.
    const restored = appendTurn(queued, { zen: false, deliverable: true });
    expect(restored.filter((entry) => entry.id === "unsent")).toHaveLength(1);
    expect(restored.at(-1)).toMatchObject({ label: "Sending…" });
    // The server echo replaces the outbox row instead of adding a second one.
    const echoed = { ...queued[0]!, pendingMessage: undefined, acknowledged: undefined };
    expect(
      appendPendingThreadMessages([echoed], [echoed], [pending("unsent")]).map((entry) => entry.id),
    ).toEqual(["unsent"]);
  });
});
