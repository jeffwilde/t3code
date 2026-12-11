#!/usr/bin/env node
// @effect-diagnostics nodeBuiltinImport:off globalConsole:off - A one-shot operator script, like the other scripts in this directory.
// Turns the text of OpenAI's billing pages into the anchor a host reads to show the API credit.
//
//   node scripts/openai-credit-anchor.ts --overview <file> [--grants <file>] --read-at <ISO instant>
//     [--spend-mark <usd>] --out <file>
//
// Copy the result to `<server state dir>/provider-anchors/openai-api-credit.json` on a host. The
// spend mark is what the organization had spent from midnight UTC of --read-at until --read-at,
// from GET /v1/organization/costs; leave it out when nothing had been spent that day.
import { readFileSync, writeFileSync } from "node:fs";

import { parseOpenAiBillingCapture } from "../apps/server/src/provider/openAiCredit.ts";

function argument(flag: string): string | undefined {
  const index = process.argv.indexOf(flag);
  return index === -1 ? undefined : process.argv[index + 1];
}

const overview = argument("--overview");
const readAt = argument("--read-at");
const out = argument("--out");
if (!overview || !readAt || !out || Number.isNaN(Date.parse(readAt))) {
  process.stderr.write(
    "usage: node scripts/openai-credit-anchor.ts --overview <file> [--grants <file>] --read-at <ISO> [--spend-mark <usd>] --out <file>\n",
  );
  process.exit(1);
}
const grants = argument("--grants");
const spendMark = Number(argument("--spend-mark") ?? "0");
const result = parseOpenAiBillingCapture({
  overview: readFileSync(overview, "utf8"),
  ...(grants ? { grants: readFileSync(grants, "utf8") } : {}),
  readAt: new Date(readAt).toISOString(),
});
if (!result.ok || !Number.isFinite(spendMark) || spendMark < 0) {
  process.stderr.write(
    `No anchor written. ${result.ok ? "The spend mark is not a dollar amount." : result.reason}\n`,
  );
  process.exit(1);
}
writeFileSync(out, `${JSON.stringify({ ...result.anchor, spendMark }, null, 2)}\n`, {
  mode: 0o600,
});
