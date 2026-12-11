import type { ServerProviderUsageLimits } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { CLAUDE_HOST_LOGIN_METHOD_ID } from "./subscriptionAccounts.ts";
import {
  CLAUDE_PLAN_LIMITS_PROMPT,
  claudePlanLimitsNotice,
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

const declined = {
  checkedAt,
  windows: [],
  unavailable: { reason: "probeFailed" },
} as ServerProviderUsageLimits;

function host(
  label: string,
  os: string | undefined,
  usageLimits: ServerProviderUsageLimits | undefined,
  phase?: string,
  authStatus: string = "authenticated",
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
            auth: { status: authStatus },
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

  it("never asks a signed-in host to sign in because Claude declined its limits read", () => {
    expect(
      claudePlanSignInRequest(
        new Map([host("apex", "linux", declined), host("p1", "linux", unsupported)]),
      ),
    ).toBeNull();
  });

  it("still asks when the host that could not read limits is signed out", () => {
    expect(
      claudePlanSignInRequest(
        new Map([host("apex", "linux", declined, undefined, "unauthenticated")]),
      ),
    ).toEqual({
      message: CLAUDE_PLAN_LIMITS_PROMPT,
      methodId: CLAUDE_HOST_LOGIN_METHOD_ID,
      environmentId: "apex",
      instanceId: "claudeAgent",
    });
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

describe("claude plan limits notice", () => {
  const now = Date.parse(checkedAt);
  it("says reads are being waited on when a signed-in host has no reading", () => {
    expect(claudePlanLimitsNotice(new Map([host("apex", "linux", declined)]), now)).toContain(
      "signed in and will ask again",
    );
  });

  it("shows the age of a reading that is not being refreshed", () => {
    expect(
      claudePlanLimitsNotice(new Map([host("apex", "linux", weekly)]), now + 3 * 3_600_000),
    ).toBe("Claude has not answered a plan limit read for 3 hours. The last reading is shown.");
  });

  it("stays quiet for a fresh reading, a missing sign-in, and a signed-out host", () => {
    expect(
      claudePlanLimitsNotice(new Map([host("apex", "linux", weekly)]), now + 60_000),
    ).toBeNull();
    expect(claudePlanLimitsNotice(new Map([host("apex", "linux", unsupported)]), now)).toBeNull();
    expect(
      claudePlanLimitsNotice(
        new Map([host("apex", "linux", declined, undefined, "unauthenticated")]),
        now,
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
