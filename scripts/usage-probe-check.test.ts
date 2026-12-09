import { assert, describe, it } from "@effect/vitest";

import {
  type TruthFile,
  type UsageProbe,
  checkUsageProbe,
  hashEmail,
  parsePairingUrl,
  projectUsageProbe,
  redactEmails,
} from "./usage-probe-check.ts";

const truth: TruthFile = {
  rows: [
    { id: "codex.credits", kind: "count", value: 212182, unit: "credits" },
    { id: "claude.session", label: "Session", kind: "percent-used", value: null },
    { id: "claude.weekly", label: "Weekly", value: 83 },
    { id: "claude.weekly-fable", label: "Weekly · Fable", value: 48 },
    { id: "claude.resets", kind: "count", value: 2 },
    { id: "mistral.vibe", label: "Included Vibe usage", limit: 300 },
    { id: "mistral.api", label: "Included API usage", limit: 30 },
    { id: "grok.weekly", label: "Weekly Ultra Limit", value: 5 },
  ],
};

function signedIn(instanceId: string, driver: string, usageLimits: UsageProbe["providers"][number]["usageLimits"]) {
  return {
    instanceId,
    driver,
    enabled: true,
    auth: { status: "authenticated", label: "jeff@robo.ai" },
    ...(usageLimits ? { usageLimits } : {}),
  };
}

function passingProbe(): UsageProbe {
  return {
    origin: "https://apex.example",
    serverVersion: "2.9.7",
    readAt: "2026-12-09T22:00:00.000Z",
    host: "apex",
    providers: [
      signedIn("codex", "codex", {
        windows: [
          { id: "primary", kind: "session", label: "Session", usedPercent: 10, resetsAt: "2026-12-10T00:00:00.000Z" },
          { id: "secondary", kind: "weekly", label: "Weekly", usedPercent: 100, resetsAt: "2026-12-12T23:04:07.000Z" },
          { id: "codex-credits", kind: "other", label: "Credits", usedPercent: 0, meter: "amount", remainingAmount: "212182 credits" },
        ],
      }),
      signedIn("claudeAgent", "claudeAgent", {
        windows: [
          { id: "seven_day", kind: "weekly", label: "Weekly", usedPercent: 83, resetsAt: "2026-12-10T18:00:00.000Z" },
          { id: "fable", kind: "weekly", label: "Weekly · Fable", usedPercent: 48, resetsAt: "2026-12-10T18:00:00.000Z" },
        ],
        resetCredits: { availableCount: 2 },
      }),
      signedIn("grok", "grok", {
        windows: [
          { id: "weekly", kind: "weekly", label: "Weekly Ultra Limit", usedPercent: 5, resetsAt: "2026-12-16T20:23:41.000Z" },
        ],
      }),
      signedIn("mistral", "mistral", {
        windows: [
          {
            id: "vibe",
            kind: "monthly",
            label: "Included Vibe usage",
            usedPercent: 2.6126142266666665,
            allowanceAmount: 300,
            remainingAmount: 292.16215732,
            currency: "USD",
            resetsAt: "2027-01-01T00:00:00.000Z",
            windowDurationMins: 44640,
          },
          {
            id: "api",
            kind: "monthly",
            label: "Included API usage",
            usedPercent: 0.004890666666666666,
            allowanceAmount: 30,
            remainingAmount: 29.9985328,
            currency: "USD",
            resetsAt: "2027-01-01T00:00:00.000Z",
            windowDurationMins: 44640,
          },
        ],
      }),
    ],
    usageLimitSources: [],
  };
}

const options = {
  expectVersion: "2.9.7",
  fullClaudeSignInHost: "apex",
  answeringInstanceIds: ["codex", "claudeAgent", "grok", "mistral"],
};

function failed(probe: UsageProbe) {
  return checkUsageProbe(probe, truth, options).filter((entry) => !entry.pass).map((entry) => entry.id);
}

describe("usage probe check", () => {
  it("passes a probe built from the recorded limits", () => {
    assert.deepEqual(failed(passingProbe()), []);
  });

  it("passes when Codex reports no session window", () => {
    const probe = passingProbe();
    const codex = probe.providers[0]!;
    const broken = {
      ...probe,
      providers: probe.providers.map((provider) =>
        provider.driver === "codex"
          ? {
              ...codex,
              usageLimits: {
                windows: codex.usageLimits!.windows!.filter((window) => window.kind !== "session"),
              },
            }
          : provider,
      ),
    };
    assert.deepEqual(failed(broken), []);
  });

  it("fails when a reported Codex session window has no reset", () => {
    const probe = passingProbe();
    const codex = probe.providers[0]!;
    const broken = {
      ...probe,
      providers: probe.providers.map((provider) =>
        provider.driver === "codex"
          ? {
              ...codex,
              usageLimits: {
                windows: codex.usageLimits!.windows!.map((window) =>
                  window.kind === "session" ? { ...window, resetsAt: undefined } : window,
                ),
              },
            }
          : provider,
      ),
    };
    assert.equal(failed(broken).includes("H2"), true);
  });

  it("fails when the Codex balance contains a dollar sign", () => {
    const probe = passingProbe();
    const credits = probe.providers[0]!.usageLimits!.windows!.find((window) => window.id === "codex-credits")!;
    const broken = {
      ...probe,
      providers: probe.providers.map((provider) =>
        provider.driver === "codex"
          ? {
              ...provider,
              usageLimits: {
                windows: provider.usageLimits!.windows!.map((window) =>
                  window.id === "codex-credits"
                    ? { ...credits, remainingAmount: "$212182" }
                    : window,
                ),
              },
            }
          : provider,
      ),
    };
    assert.equal(failed(broken).includes("H3"), true);
  });

  it("fails when the Mistral pool limits are swapped", () => {
    const probe = passingProbe();
    const broken = {
      ...probe,
      providers: probe.providers.map((provider) =>
        provider.driver === "mistral"
          ? {
              ...provider,
              usageLimits: {
                windows: provider.usageLimits!.windows!.map((window) =>
                  window.id === "vibe"
                    ? { ...window, allowanceAmount: 30 }
                    : window.id === "api"
                      ? { ...window, allowanceAmount: 300 }
                      : window,
                ),
              },
            }
          : provider,
      ),
    };
    assert.deepEqual(failed(broken), ["H6"]);
  });

  it("fails when the Fable window is missing", () => {
    const probe = passingProbe();
    const broken = {
      ...probe,
      providers: probe.providers.map((provider) =>
        provider.driver === "claudeAgent"
          ? {
              ...provider,
              usageLimits: {
                ...provider.usageLimits,
                windows: provider.usageLimits!.windows!.filter((window) => window.label !== "Weekly · Fable"),
              },
            }
          : provider,
      ),
    };
    assert.deepEqual(failed(broken), ["H4"]);
  });

  it("replaces e-mail addresses with a hash and keeps the pairing token out of the origin", () => {
    const projected = projectUsageProbe(
      {
        environment: { serverVersion: "2.9.7" },
        providers: [
          {
            instanceId: "codex",
            driver: "codex",
            enabled: true,
            auth: { status: "authenticated", label: "Jeff <jeff@robo.ai>" },
          },
        ],
      },
      { origin: "https://apex.example", readAt: "2026-12-09T22:00:00.000Z", host: "apex" },
    );
    assert.equal(projected.providers[0]?.auth.label, `Jeff <${hashEmail("jeff@robo.ai")}>`);
    assert.equal(JSON.stringify(projected).includes("jeff@robo.ai"), false);
    const target = parsePairingUrl("https://apex.example/pair#token=secret-token");
    assert.equal(target.origin, "https://apex.example");
    assert.equal(target.credential, "secret-token");
    assert.equal(target.origin.includes("secret-token"), false);
    assert.equal(redactEmails("a@b.co").includes("@"), false);
  });
});
