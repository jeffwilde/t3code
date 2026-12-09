import type { ServerProviderUsageLimits } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { CLAUDE_HOST_LOGIN_METHOD_ID } from "./subscriptionAccounts.ts";
import {
  CLAUDE_PLAN_LIMITS_PROMPT,
  claudePlanSignInRequest,
  pickClaudePlanSignInHost,
  type ClaudePlanHostPresentation,
  type ClaudePlanSignInCandidate,
} from "./usageLimits.ts";

const checkedAt = "2026-12-09T21:42:55.000Z";

const unsupported = {
  checkedAt,
  windows: [],
  unavailable: {
    reason: "unsupported",
    message: "Plan limits are read by a host signed in with the full Claude login.",
  },
} as ServerProviderUsageLimits;

const weekly = {
  checkedAt,
  windows: [{ id: "seven_day", label: "Weekly", kind: "weekly", usedPercent: 83 }],
} as ServerProviderUsageLimits;

function host(
  label: string,
  os: string | undefined,
  usageLimits: ServerProviderUsageLimits | undefined,
  phase?: string,
): [string, ClaudePlanHostPresentation] {
  return [
    label,
    {
      entry: { target: { label } },
      ...(phase === undefined ? {} : { connection: { phase } }),
      serverConfig: {
        ...(os === undefined ? {} : { environment: { platform: { os } } }),
        providers: [
          {
            driver: "claudeAgent",
            enabled: true,
            installed: true,
            instanceId: "claudeAgent",
            ...(usageLimits === undefined ? {} : { usageLimits }),
          },
        ],
      },
    },
  ];
}

describe("claude plan limits prompt", () => {
  it("asks for claude-host-login when four hosts have no readable plan limits", () => {
    const request = claudePlanSignInRequest(
      new Map([
        host("p1", "linux", unsupported),
        host("apex", "linux", unsupported),
        host("mack", "darwin", unsupported),
        host("macked", "darwin", unsupported),
      ]),
    );
    expect(request).toEqual({
      message: CLAUDE_PLAN_LIMITS_PROMPT,
      methodId: CLAUDE_HOST_LOGIN_METHOD_ID,
      environmentId: "apex",
      instanceId: "claudeAgent",
    });
    expect(request?.methodId).toBe("claude-host-login");
  });

  it("shows no prompt when one host can read plan limits", () => {
    expect(
      claudePlanSignInRequest(
        new Map([
          host("p1", "linux", unsupported),
          host("apex", "linux", weekly),
          host("mack", "darwin", unsupported),
          host("macked", "darwin", unsupported),
        ]),
      ),
    ).toBeNull();
  });

  it("stays quiet when no enabled Claude instance is connected", () => {
    expect(
      claudePlanSignInRequest(
        new Map([
          [
            "desk",
            {
              entry: { target: { label: "desk" } },
              serverConfig: {
                providers: [
                  {
                    driver: "codex",
                    enabled: true,
                    installed: true,
                    instanceId: "codex",
                    usageLimits: weekly,
                  },
                ],
              },
            },
          ],
        ]),
      ),
    ).toBeNull();
  });
});

describe("pickClaudePlanSignInHost", () => {
  const candidate = (
    label: string,
    os: string | undefined,
    reachable: boolean,
  ): ClaudePlanSignInCandidate => ({
    environmentId: label,
    label,
    instanceId: "claudeAgent",
    os,
    reachable,
  });

  it("prefers a reachable Linux host and keeps label order", () => {
    expect(
      pickClaudePlanSignInHost([
        candidate("p1", "linux", true),
        candidate("macked", "darwin", true),
        candidate("apex", "linux", true),
      ])?.label,
    ).toBe("apex");
  });

  it("uses any reachable host when no Linux host is reachable", () => {
    expect(
      pickClaudePlanSignInHost([
        candidate("p1", "linux", false),
        candidate("macked", "darwin", true),
        candidate("mack", "darwin", true),
      ])?.label,
    ).toBe("mack");
  });
});
