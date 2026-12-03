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
});
