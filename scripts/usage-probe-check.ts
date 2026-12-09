#!/usr/bin/env node
// @effect-diagnostics nodeBuiltinImport:off - This probe is a Node script, same as the other scripts in this directory.

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** The sentence a host without the full Claude login reports. */
export const CLAUDE_PLAN_LIMITS_MESSAGE =
  "Plan limits are read by a host signed in with the full Claude login.";

const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;

export interface ProbeWindow {
  readonly id?: string;
  readonly kind?: string;
  readonly label?: string;
  readonly usedPercent?: number;
  readonly resetsAt?: string;
  readonly windowDurationMins?: number;
  readonly allowanceAmount?: number;
  readonly remainingAmount?: number | string;
  readonly currency?: string;
  readonly meter?: string;
}

export interface ProbeRoute {
  readonly id?: string;
  readonly kind?: string;
  readonly label?: string;
  readonly selectable?: boolean;
}

export interface ProbeProvider {
  readonly instanceId: string;
  readonly driver: string;
  readonly enabled: boolean;
  readonly auth: { readonly status: string; readonly label?: string };
  readonly usageLimits?: {
    readonly windows?: ReadonlyArray<ProbeWindow>;
    readonly unavailable?: { readonly reason?: string; readonly message?: string };
    readonly routes?: ReadonlyArray<ProbeRoute>;
    readonly resetCredits?: { readonly availableCount?: number };
  };
}

export interface UsageProbe {
  readonly origin: string;
  readonly serverVersion: string;
  readonly readAt: string;
  readonly host?: string;
  readonly providers: ReadonlyArray<ProbeProvider>;
  readonly usageLimitSources: ReadonlyArray<unknown>;
}

export interface TruthRow {
  readonly id: string;
  readonly label?: string;
  readonly kind?: string;
  readonly value?: number | null;
  readonly unit?: string;
  readonly limit?: number;
}

export interface TruthFile {
  readonly rows: ReadonlyArray<TruthRow>;
}

export interface CheckInput {
  readonly expectVersion?: string;
  readonly fullClaudeSignInHost?: string;
  readonly raw?: {
    readonly mistralBudget?: unknown;
    readonly grokBilling?: unknown;
  };
  readonly answeringInstanceIds?: ReadonlyArray<string>;
}

export interface CheckLine {
  readonly id: string;
  readonly pass: boolean;
  readonly detail: string;
}

export function hashEmail(email: string): string {
  return createHash("sha256").update(email.toLowerCase()).digest("hex");
}

export function redactEmails<T>(value: T): T {
  if (typeof value === "string") {
    return value.replace(EMAIL, (email) => hashEmail(email)) as T;
  }
  if (Array.isArray(value)) return value.map((entry) => redactEmails(entry)) as T;
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).map(([key, entry]) => [key, redactEmails(entry)]),
    ) as T;
  }
  return value;
}

export function parsePairingUrl(pairingUrl: string): {
  readonly origin: string;
  readonly httpBaseUrl: string;
  readonly wsBaseUrl: string;
  readonly credential: string;
} {
  const url = new URL(pairingUrl);
  const credential = new URLSearchParams(url.hash.replace(/^#/, "")).get("token")?.trim() ?? "";
  if (!credential) throw new Error("The pairing URL has no token.");
  const ws = new URL(url.origin);
  ws.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  ws.pathname = "/ws";
  return { origin: url.origin, httpBaseUrl: url.origin, wsBaseUrl: ws.origin, credential };
}

export function projectUsageProbe(
  config: {
    readonly environment?: { readonly serverVersion?: string };
    readonly providers?: ReadonlyArray<{
      readonly instanceId: string;
      readonly driver: string;
      readonly enabled: boolean;
      readonly auth: { readonly status: string; readonly label?: string };
      readonly usageLimits?: ProbeProvider["usageLimits"];
    }>;
    readonly usageLimitSources?: ReadonlyArray<unknown>;
  },
  input: { readonly origin: string; readonly readAt: string; readonly host?: string },
): UsageProbe {
  const projected: UsageProbe = {
    origin: input.origin,
    serverVersion: config.environment?.serverVersion ?? "",
    readAt: input.readAt,
    ...(input.host ? { host: input.host } : {}),
    providers: (config.providers ?? []).map((provider) => ({
      instanceId: provider.instanceId,
      driver: provider.driver,
      enabled: provider.enabled,
      auth: {
        status: provider.auth.status,
        ...(provider.auth.label ? { label: provider.auth.label } : {}),
      },
      ...(provider.usageLimits ? { usageLimits: provider.usageLimits } : {}),
    })),
    usageLimitSources: config.usageLimitSources ?? [],
  };
  return redactEmails(projected);
}

function truthRow(truth: TruthFile, id: string): TruthRow | undefined {
  return truth.rows.find((row) => row.id === id);
}

function providersByDriver(probe: UsageProbe, driver: string): ReadonlyArray<ProbeProvider> {
  const names = driver === "claude" ? ["claude", "claudeAgent"] : [driver];
  return probe.providers.filter((provider) => names.includes(provider.driver));
}

function windowsOf(provider: ProbeProvider | undefined): ReadonlyArray<ProbeWindow> {
  return provider?.usageLimits?.windows ?? [];
}

function creditsCount(window: ProbeWindow | undefined): number | undefined {
  if (!window || window.currency) return undefined;
  if (typeof window.remainingAmount === "number" && Number.isInteger(window.remainingAmount)) {
    return window.remainingAmount;
  }
  if (typeof window.remainingAmount !== "string") return undefined;
  const match = /^(\d{1,3}(?:,\d{3})*|\d+) credits$/.exec(window.remainingAmount.trim());
  if (!match) return undefined;
  return Number(match[1]!.replaceAll(",", ""));
}

function withinRatio(actual: number, expected: number, ratio: number): boolean {
  if (expected === 0) return actual === 0;
  return Math.abs(actual - expected) / Math.abs(expected) <= ratio;
}

function line(id: string, pass: boolean, detail: string): CheckLine {
  return { id, pass, detail };
}

function containsMoney(value: unknown): boolean {
  return JSON.stringify(value).includes("$") || JSON.stringify(value).includes("USD");
}

function mistralUsed(detail: {
  readonly usage_percentage?: number;
  readonly initial_budget?: number;
}): { readonly percent?: number; readonly used?: number } {
  const percent = detail.usage_percentage;
  const initial = detail.initial_budget;
  return {
    ...(typeof percent === "number" ? { percent } : {}),
    ...(typeof percent === "number" && typeof initial === "number"
      ? { used: (initial * percent) / 100 }
      : {}),
  };
}

export function checkUsageProbe(
  probe: UsageProbe,
  truth: TruthFile,
  input: CheckInput = {},
): ReadonlyArray<CheckLine> {
  const lines: CheckLine[] = [];
  const codex = providersByDriver(probe, "codex")[0];
  const codexWindows = windowsOf(codex);
  const session = codexWindows.find((window) => window.kind === "session" || window.label === "Session");
  const weekly = codexWindows.find(
    (window) =>
      (window.kind === "weekly" || window.label === "Weekly" || window.label === "Weekly limit") &&
      !window.label?.startsWith("Weekly ·"),
  );
  const credits = codexWindows.find((window) => window.id === "codex-credits" || window.label === "Credits");
  const count = creditsCount(credits);
  const expectedCredits = truthRow(truth, "codex.credits")?.value;
  const sessionTruth = truthRow(truth, "codex.session");
  const sessionReported =
    sessionTruth !== undefined && sessionTruth.value !== null && sessionTruth.value !== undefined;
  // No row, or a null row, means the provider did not report a session window. Absence is a pass.
  // A window that is present still needs its reset. A numeric truth value requires the window.
  const sessionOk = sessionReported
    ? session?.resetsAt !== undefined
    : session === undefined || session.resetsAt !== undefined;
  lines.push(
    line(
      "H1",
      input.expectVersion !== undefined && probe.serverVersion === input.expectVersion,
      input.expectVersion === undefined
        ? "expected server version was not given"
        : `serverVersion ${probe.serverVersion || "(empty)"} equals ${input.expectVersion}`,
    ),
  );
  lines.push(
    line(
      "H2",
      sessionOk &&
        weekly?.resetsAt !== undefined &&
        count !== undefined &&
        typeof expectedCredits === "number" &&
        withinRatio(count, expectedCredits, 0.05),
      "Codex weekly window has a reset; a missing session window is valid; credits are an integer count",
    ),
  );
  lines.push(
    line(
      "H3",
      codex !== undefined && !containsMoney(codex),
      "no $ or USD under the Codex provider",
    ),
  );

  const fullHost =
    input.fullClaudeSignInHost !== undefined && probe.host === input.fullClaudeSignInHost;
  const claudeProviders = providersByDriver(probe, "claude");
  if (input.fullClaudeSignInHost === undefined || probe.host === undefined) {
    lines.push(line("H4", false, "probe host or the full Claude sign-in host was not given"));
    lines.push(line("H5", false, "probe host or the full Claude sign-in host was not given"));
  } else if (fullHost) {
    const claude = claudeProviders[0];
    const claudeWindows = windowsOf(claude);
    const sessionTruth = truthRow(truth, "claude.session");
    const sessionWindow = claudeWindows.find(
      (window) => window.kind === "session" || window.label === "Session",
    );
    const weeklyWindow = claudeWindows.find(
      (window) => window.label === "Weekly" || (window.kind === "weekly" && !window.label?.includes("·")),
    );
    const fable = claudeWindows.find((window) => window.label?.startsWith("Weekly ·"));
    const resets = truthRow(truth, "claude.resets")?.value;
    const resetCount = claude?.usageLimits?.resetCredits?.availableCount;
    const percentsOk = claudeWindows.every(
      (window) =>
        typeof window.usedPercent === "number" && window.usedPercent >= 0 && window.usedPercent <= 100,
    );
    const sessionOk =
      sessionTruth?.value === null || sessionTruth?.value === undefined
        ? sessionWindow === undefined
        : sessionWindow?.resetsAt !== undefined;
    lines.push(
      line(
        "H4",
        claude !== undefined &&
          sessionOk &&
          weeklyWindow?.resetsAt !== undefined &&
          fable?.resetsAt !== undefined &&
          percentsOk &&
          (typeof resets !== "number" || resets <= 0 || resetCount === resets),
        "Claude on the full sign-in host has its plan windows and reset count",
      ),
    );
    lines.push(line("H5", true, "this host holds the full Claude sign-in"));
  } else {
    lines.push(line("H4", true, "this host is not the full Claude sign-in host"));
    const unsupported = claudeProviders.every(
      (provider) =>
        provider.usageLimits?.unavailable?.reason === "unsupported" &&
        provider.usageLimits.unavailable.message === CLAUDE_PLAN_LIMITS_MESSAGE,
    );
    lines.push(
      line(
        "H5",
        claudeProviders.length > 0 && unsupported,
        "Claude on this host reports the full-login message",
      ),
    );
  }

  const mistral = providersByDriver(probe, "mistral")[0];
  const vibe = windowsOf(mistral).find((window) => window.id === "vibe");
  const api = windowsOf(mistral).find((window) => window.id === "api");
  const vibeTruth = truthRow(truth, "mistral.vibe");
  const apiTruth = truthRow(truth, "mistral.api");
  let rawOk = true;
  let rawDetail = "";
  const budget = input.raw?.mistralBudget as
    | { vibe_budget?: { usage_percentage?: number; initial_budget?: number }; api_budget?: { usage_percentage?: number; initial_budget?: number } }
    | undefined;
  if (budget) {
    const vibeRaw = mistralUsed(budget.vibe_budget ?? {});
    const apiRaw = mistralUsed(budget.api_budget ?? {});
    const percentClose = (actual: number | undefined, expected: number | undefined) =>
      actual !== undefined && expected !== undefined && Math.abs(actual - expected) <= 1;
    const amountClose = (window: ProbeWindow | undefined, used: number | undefined, initial: number | undefined) => {
      if (used === undefined || initial === undefined || typeof window?.remainingAmount !== "number") {
        return false;
      }
      return Math.abs(initial - window.remainingAmount - used) <= 0.01;
    };
    rawOk =
      percentClose(vibe?.usedPercent, vibeRaw.percent) &&
      percentClose(api?.usedPercent, apiRaw.percent) &&
      amountClose(vibe, vibeRaw.used, budget.vibe_budget?.initial_budget) &&
      amountClose(api, apiRaw.used, budget.api_budget?.initial_budget);
    rawDetail = rawOk ? "" : "; raw budget does not match";
  }
  lines.push(
    line(
      "H6",
      vibe?.label === vibeTruth?.label &&
        api?.label === apiTruth?.label &&
        vibe?.allowanceAmount === vibeTruth?.limit &&
        api?.allowanceAmount === apiTruth?.limit &&
        vibe?.resetsAt !== undefined &&
        api?.resetsAt !== undefined &&
        (vibe?.windowDurationMins ?? 0) > 0 &&
        (api?.windowDurationMins ?? 0) > 0 &&
        rawOk,
      `Mistral pools keep their own labels, limits, and pace period${rawDetail}`,
    ),
  );

  const grok = providersByDriver(probe, "grok")[0];
  const grokWindows = windowsOf(grok).filter((window) => window.resetsAt !== undefined);
  let grokRawOk = true;
  const grokBody = input.raw?.grokBilling as { config?: { creditUsagePercent?: number } } | undefined;
  if (grokBody?.config?.creditUsagePercent !== undefined) {
    const percent = grokWindows[0]?.usedPercent;
    grokRawOk =
      percent !== undefined && Math.abs(percent - grokBody.config.creditUsagePercent) <= 1;
  }
  lines.push(
    line(
      "H7",
      grokWindows.length === 1 && grokRawOk,
      "Grok has one plan window with a reset",
    ),
  );

  const banned = probe.providers.some((provider) => {
    const limits = provider.usageLimits;
    const labelled = [...(limits?.windows ?? []), ...(limits?.routes ?? [])].some(
      (entry) => entry.label === "API usage included with plan",
    );
    const selectableKey = (limits?.routes ?? []).some(
      (route) => route.kind === "included-api" && route.selectable === true,
    );
    return labelled || selectableKey;
  });
  lines.push(
    line("H8", !banned, "no included-API route is selectable and the old API-usage label is absent"),
  );

  if (input.answeringInstanceIds === undefined) {
    lines.push(line("H9", true, "chats-before.json was not given"));
  } else {
    const answering = input.answeringInstanceIds.every((instanceId) =>
      probe.providers.some(
        (provider) =>
          provider.instanceId === instanceId &&
          provider.enabled &&
          provider.auth.status === "authenticated",
      ),
    );
    lines.push(
      line("H9", answering, "every provider that answered before the run is still signed in"),
    );
  }
  return lines;
}

function readJson(path: string): unknown {
  return JSON.parse(readFileSync(path, "utf8"));
}

const FLAGS_WITH_VALUES = new Set([
  "--truth",
  "--raw",
  "--hosts",
  "--expect-version",
  "--chats",
]);

function argument(flag: string, argv: ReadonlyArray<string>): string | undefined {
  const index = argv.indexOf(flag);
  return index === -1 ? undefined : argv[index + 1];
}

function positional(argv: ReadonlyArray<string>): string | undefined {
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]!;
    if (FLAGS_WITH_VALUES.has(arg)) {
      index += 1;
      continue;
    }
    if (!arg.startsWith("--")) return arg;
  }
  return undefined;
}

export function checkFromFiles(argv: ReadonlyArray<string>): ReadonlyArray<CheckLine> {
  const probePath = positional(argv);
  const truthPath = argument("--truth", argv);
  if (!probePath || !truthPath) {
    throw new Error(
      "usage: node scripts/usage-probe-check.ts <probe.json> --truth <provider-truth.json> [--raw <dir>] [--hosts <hosts.json>] [--expect-version <version>] [--chats <chats-before.json>]",
    );
  }
  const probe = readJson(probePath) as UsageProbe;
  const truth = readJson(truthPath) as TruthFile;
  const hostsPath = argument("--hosts", argv);
  const hosts = hostsPath
    ? (readJson(hostsPath) as { fullClaudeSignInHost?: string })
    : undefined;
  const rawDir = argument("--raw", argv);
  const chatsPath = argument("--chats", argv);
  const chats = chatsPath
    ? (readJson(chatsPath) as { answering?: ReadonlyArray<string> })
    : undefined;
  return checkUsageProbe(probe, truth, {
    ...(argument("--expect-version", argv)
      ? { expectVersion: argument("--expect-version", argv) }
      : {}),
    ...(hosts?.fullClaudeSignInHost ? { fullClaudeSignInHost: hosts.fullClaudeSignInHost } : {}),
    ...(rawDir
      ? {
          raw: {
            ...(exists(rawDir, "mistral-billing-budget.json")
              ? { mistralBudget: readJson(resolve(rawDir, "mistral-billing-budget.json")) }
              : {}),
            ...(exists(rawDir, "grok-billing-credits.json")
              ? { grokBilling: readJson(resolve(rawDir, "grok-billing-credits.json")) }
              : {}),
          },
        }
      : {}),
    ...(chats?.answering ? { answeringInstanceIds: chats.answering } : {}),
  });
}

function exists(dir: string, name: string): boolean {
  try {
    readFileSync(resolve(dir, name));
    return true;
  } catch {
    return false;
  }
}

if (process.argv[1] && resolve(fileURLToPath(import.meta.url)) === resolve(process.argv[1])) {
  try {
    const lines = checkFromFiles(process.argv.slice(2));
    for (const entry of lines) {
      process.stdout.write(`${entry.pass ? "pass" : "fail"} ${entry.id} ${entry.detail}\n`);
    }
    process.exitCode = lines.some((entry) => !entry.pass) ? 1 : 0;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    process.stderr.write(`${message}\n`);
    process.exitCode = 1;
  }
}
