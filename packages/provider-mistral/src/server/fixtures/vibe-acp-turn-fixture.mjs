#!/usr/bin/env node
// Speaks ACP v1 over newline JSON. It never calls a model or a network.
import { createInterface } from "node:readline";
import { writeFileSync, writeSync } from "node:fs";

const mode = process.env.VIBE_FIXTURE_MODE ?? "turn";
const reportPath = process.env.VIBE_FIXTURE_REPORT;
const report = {
  apiKeyPresent: Object.hasOwn(process.env, "MISTRAL_API_KEY"),
  methods: [],
  clientMeta: null,
  cancelled: false,
  raw: [],
};
let heldPromptId;

function persist() {
  if (reportPath) writeFileSync(reportPath, JSON.stringify(report));
}

function send(message) {
  writeSync(1, `${JSON.stringify(message)}\n`);
}

function succeed(id, result) {
  send({ jsonrpc: "2.0", id, result });
}

function fail(id, message) {
  send({ jsonrpc: "2.0", id, error: { code: -32603, message } });
}

function textOf(params) {
  return JSON.stringify(params?.prompt ?? "");
}

function onMessage(message) {
  if (Array.isArray(message)) {
    for (const entry of message) onMessage(entry);
    return;
  }
  if (report.raw.length < 8) {
    report.raw.push(JSON.stringify(message).slice(0, 500));
  }
  const method = typeof message.method === "string" ? message.method : undefined;
  if (method) report.methods.push(method);
  if (method === "initialize") {
    report.clientMeta = message.params?.clientCapabilities?._meta ?? null;
    succeed(message.id, {
      protocolVersion: 1,
      agentCapabilities: { loadSession: true },
      authMethods: [
        {
          id: "browser-auth-delegated",
          name: "Sign in through Mistral AI Studio",
        },
      ],
    });
    persist();
    return;
  }
  if (method === "session/new") {
    succeed(message.id, { sessionId: "fixture-session" });
    persist();
    return;
  }
  if (method === "session/load") {
    succeed(message.id, {});
    persist();
    return;
  }
  if (method === "session/prompt") {
    if (textOf(message.params).includes("hold")) {
      heldPromptId = message.id;
      persist();
      return;
    }
    send({
      jsonrpc: "2.0",
      method: "session/update",
      params: {
        sessionId: message.params?.sessionId,
        update: {
          sessionUpdate: "agent_message_chunk",
          content: { type: "text", text: "fixture-token" },
        },
      },
    });
    succeed(message.id, { stopReason: "end_turn" });
    persist();
    return;
  }
  if (method === "session/cancel") {
    report.cancelled = true;
    if (heldPromptId !== undefined) {
      succeed(heldPromptId, { stopReason: "cancelled" });
      heldPromptId = undefined;
    }
    persist();
    return;
  }
  if (method === "_auth/status") {
    succeed(message.id, {
      authenticated: false,
      authState: "signed_out",
      signOutAvailable: false,
      customDomain: null,
      customDomainLocked: false,
      configError: null,
    });
    persist();
    return;
  }
  if (method === "authenticate") {
    const action = message.params?._meta?.action ?? "start";
    if (action === "start") {
      succeed(message.id, {
        _meta: {
          "browser-auth-delegated": {
            attemptId: "attempt-1",
            expiresAt: "2027-06-01T00:00:00.000Z",
            signInUrl: "https://console.mistral.ai/vibe/sign-in",
          },
        },
      });
      persist();
      return;
    }
    if (mode === "auth-expired") {
      fail(message.id, "Browser sign-in expired.");
      persist();
      return;
    }
    if (mode === "auth-denied") {
      fail(message.id, "Browser sign-in was denied.");
      persist();
      return;
    }
    if (mode === "auth-hold") {
      heldPromptId = message.id;
      persist();
      return;
    }
    succeed(message.id, {
      _meta: { "browser-auth-delegated": { status: "completed" } },
    });
    persist();
    return;
  }
  if (message.id !== undefined) fail(message.id, "Method not found");
  persist();
}

persist();
createInterface({ input: process.stdin }).on("line", (line) => {
  const trimmed = line.trim();
  if (trimmed.length === 0) return;
  try {
    onMessage(JSON.parse(trimmed));
  } catch {
    if (report.raw.length < 8) report.raw.push(trimmed.slice(0, 500));
    persist();
  }
});
