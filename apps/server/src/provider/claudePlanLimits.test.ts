import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as TestClock from "effect/testing/TestClock";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import {
  CLAUDE_PLAN_LIMITS_MESSAGE,
  claudePlanResetsApply,
  claudePlanUsesSavedOAuth,
  makePlanLimitCache,
  makeUsageReadThrottle,
  readClaudePlanLimits,
  type ClaudePlanProbe,
} from "./claudePlanLimits.ts";
import { claudeUsageResponseToLimits } from "./claudeUsageLimits.ts";

const recordedUsage = JSON.parse(
  NodeFS.readFileSync(
    NodePath.join(import.meta.dirname, "testFixtures/claude-get-usage.json"),
    "utf8",
  ),
) as ClaudePlanProbe["usage"];

const sharedEnv = { CLAUDE_CODE_OAUTH_TOKEN: "shared-token", HOME: "/home/jeff" };

const readWith = (probe: (environment: NodeJS.ProcessEnv) => Effect.Effect<ClaudePlanProbe>) =>
  Effect.gen(function* () {
    const cache = yield* makePlanLimitCache;
    const environments: NodeJS.ProcessEnv[] = [];
    const read = readClaudePlanLimits({
      processEnv: sharedEnv,
      cache,
      probe: (environment) =>
        Effect.gen(function* () {
          environments.push(environment);
          return yield* probe(environment);
        }),
    });
    return { read, environments, cache };
  });

describe("Claude plan limits", () => {
  it.effect(
    "a signed-in host whose usage read is declined is not asked to sign in, and is asked again in ten minutes",
    () =>
      Effect.gen(function* () {
        let declined = true;
        const { read, environments } = yield* readWith(() =>
          Effect.succeed(
            declined
              ? { subscriptionType: "max", usage: { rate_limits_available: false } }
              : { subscriptionType: "max", usage: recordedUsage },
          ),
        );
        expect((yield* read)._tag).toBe("probe-failed");
        expect(environments).toHaveLength(1);

        yield* TestClock.adjust("9 minutes");
        expect((yield* read)._tag).toBe("probe-failed");
        expect(environments).toHaveLength(1);

        declined = false;
        yield* TestClock.adjust("2 minutes");
        expect((yield* read)._tag).toBe("full");
        expect(environments).toHaveLength(2);
      }),
  );

  it.effect(
    "shared token only is unsupported, reads no resets, and does not probe again within the hour",
    () =>
      Effect.gen(function* () {
        const { read, environments } = yield* readWith(() =>
          Effect.succeed({ usage: { rate_limits_available: false } }),
        );
        const first = yield* read;
        expect(first._tag).toBe("unsupported");
        expect(environments).toHaveLength(1);
        expect(environments[0]).not.toHaveProperty("CLAUDE_CODE_OAUTH_TOKEN");
        expect(environments[0]?.HOME).toBe("/home/jeff");
        expect(
          claudePlanResetsApply({
            full: false,
            usesSavedOAuth: false,
            unavailable: true,
            platform: "linux",
          }),
        ).toBe(false);
        const { limits } = claudeUsageResponseToLimits({
          checkedAt: "2026-12-09T21:49:30.000Z",
          response: { rate_limits_available: false, rate_limits: null },
        });
        expect(limits.unavailable).toEqual({
          reason: "unsupported",
          message: CLAUDE_PLAN_LIMITS_MESSAGE,
        });

        yield* TestClock.adjust("30 minutes");
        expect((yield* read)._tag).toBe("unsupported");
        expect(environments).toHaveLength(1);

        yield* TestClock.adjust("31 minutes");
        expect((yield* read)._tag).toBe("unsupported");
        expect(environments).toHaveLength(2);
      }),
  );

  it.effect(
    "a full sign-in is read without the shared token: Weekly and Weekly · Fable, resets on Linux",
    () =>
      Effect.gen(function* () {
        const { read, environments } = yield* readWith(() =>
          Effect.succeed({
            subscriptionType: "max",
            usage: recordedUsage,
            usageCheckedAt: "2026-12-09T21:49:30.000Z",
          }),
        );
        const answer = yield* read;
        expect(answer._tag).toBe("full");
        if (answer._tag !== "full") return;
        expect(environments[0]).not.toHaveProperty("CLAUDE_CODE_OAUTH_TOKEN");
        expect(claudePlanUsesSavedOAuth(answer.probe, answer.environment)).toBe(true);
        const { limits } = claudeUsageResponseToLimits({
          checkedAt: "2026-12-09T21:49:30.000Z",
          response: recordedUsage ?? { rate_limits_available: false },
        });
        expect(limits.windows.map((window) => window.label)).not.toContain("Session");
        expect(limits.windows.find((window) => window.label === "Weekly")).toMatchObject({
          usedPercent: 83,
        });
        expect(limits.windows.find((window) => window.label === "Weekly · Fable")).toMatchObject({
          usedPercent: 48,
        });
        expect(limits.unavailable).toBeUndefined();
        expect(
          claudePlanResetsApply({
            full: true,
            usesSavedOAuth: true,
            unavailable: false,
            platform: "linux",
          }),
        ).toBe(true);
        expect(
          claudePlanResetsApply({
            full: true,
            usesSavedOAuth: true,
            unavailable: false,
            platform: "darwin",
          }),
        ).toBe(false);
      }),
  );

  it.effect("a full sign-in whose answer lacks rate limits reads no resets", () =>
    Effect.gen(function* () {
      const { read, environments } = yield* readWith(() =>
        Effect.succeed({
          subscriptionType: "max",
          usage: { rate_limits_available: false },
        }),
      );
      expect((yield* read)._tag).toBe("probe-failed");
      expect(environments).toHaveLength(1);
      expect(
        claudePlanResetsApply({
          full: false,
          usesSavedOAuth: true,
          unavailable: true,
          platform: "linux",
        }),
      ).toBe(false);
      yield* TestClock.adjust("5 minutes");
      expect((yield* read)._tag).toBe("probe-failed");
      expect(environments).toHaveLength(1);
    }),
  );

  it.effect(
    "the decline read on apex (limits null, subscription present) is unreadable, not unsupported",
    () =>
      Effect.gen(function* () {
        const { read } = yield* readWith(() =>
          Effect.succeed({
            subscriptionType: "Claude Ultra",
            usage: { rate_limits_available: true, rate_limits: null },
          }),
        );
        expect((yield* read)._tag).toBe("probe-failed");
      }),
  );

  it.effect("an API key's answer without limits stays unsupported", () =>
    Effect.gen(function* () {
      const { read } = yield* readWith(() =>
        Effect.succeed({
          apiKeySource: "ANTHROPIC_API_KEY",
          usage: { rate_limits_available: false },
        }),
      );
      expect((yield* read)._tag).toBe("unsupported");
    }),
  );

  it.effect("a thrown probe stays probe-failed and is not remembered", () =>
    Effect.gen(function* () {
      const { read, environments } = yield* readWith(() => Effect.fail("claude failed"));
      expect((yield* read)._tag).toBe("probe-failed");
      expect((yield* read)._tag).toBe("probe-failed");
      expect(environments).toHaveLength(2);
    }),
  );
});

describe("usage read throttle", () => {
  it.effect("asks a signed-in host at most every five minutes, ten after a decline", () =>
    Effect.gen(function* () {
      const throttle = yield* makeUsageReadThrottle;
      let declined = false;
      let reads = 0;
      const read = throttle.run(
        Effect.sync(() => {
          reads += 1;
          return declined
            ? ({
                subscriptionType: "max",
                usage: { rate_limits_available: true, rate_limits: null },
              } satisfies ClaudePlanProbe)
            : ({
                subscriptionType: "max",
                usage: recordedUsage,
              } satisfies ClaudePlanProbe);
        }),
      );
      yield* read;
      yield* TestClock.adjust("4 minutes");
      yield* read;
      expect(reads).toBe(1);

      declined = true;
      yield* TestClock.adjust("2 minutes");
      yield* read;
      expect(reads).toBe(2);

      yield* TestClock.adjust("9 minutes");
      yield* read;
      expect(reads).toBe(2);
      yield* TestClock.adjust("2 minutes");
      yield* read;
      expect(reads).toBe(3);

      yield* throttle.clear;
      yield* read;
      expect(reads).toBe(4);
    }),
  );

  it.effect("does not remember a read that failed", () =>
    Effect.gen(function* () {
      const throttle = yield* makeUsageReadThrottle;
      let reads = 0;
      const failing = throttle.run(
        Effect.suspend(() => {
          reads += 1;
          return Effect.fail("claude failed");
        }),
      );
      yield* Effect.result(failing);
      yield* Effect.result(failing);
      expect(reads).toBe(2);
    }),
  );
});
