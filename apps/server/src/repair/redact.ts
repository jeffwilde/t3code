/**
 * Redaction for everything a repair records, publishes or hands an agent: descriptor facts,
 * packet attachments and host-record text. Pure, so callers on any layer can use it.
 */

/** Replacement marker; distinct from settings' SECRET_REDACTED so tests can tell the layers apart. */
export const REDACTED = "[redacted]";
export const REDACTED_EMAIL = "[email]";

/** Caps applied after redaction, in code points, so a capped value never splits a surrogate pair. */
export const REDACTED_DETAIL_MAX_CHARS = 2_000;
export const REDACTED_FACT_MAX_CHARS = 512;
export const REDACTED_FACT_KEY_MAX_CHARS = 64;
export const REDACTED_FACTS_MAX_ENTRIES = 32;

const SECRET_NAME = String.raw`[A-Za-z0-9_.-]*(?:token|secret|passw(?:or)?d|passphrase|api[_-]?key|apikey|access[_-]?key|private[_-]?key|credential|authorization|session[_-]?key|cookie)[A-Za-z0-9_.-]*`;

const RULES: ReadonlyArray<readonly [RegExp, string | ((...groups: string[]) => string)]> = [
  // PEM blocks first: their bodies would otherwise be eaten piecemeal by the generic rule.
  [
    /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY-----|$)/g,
    REDACTED,
  ],
  // scheme://user:password@host
  [/\b([a-z][a-z0-9+.-]*:\/\/)[^\s/@:]+:[^\s/@]+@/gi, `$1${REDACTED}@`],
  // Authorization headers and bearer/basic schemes.
  [/\b(authorization\s*[:=]\s*)(?:"[^"]*"|'[^']*'|[^\r\n]+)/gi, `$1${REDACTED}`],
  [/\b(bearer|basic|token)\s+[A-Za-z0-9._~+/=-]{8,}/gi, `$1 ${REDACTED}`],
  // JSON or YAML-ish "secretName": "value"
  [
    new RegExp(String.raw`(["']?${SECRET_NAME}["']?\s*:\s*)("(?:[^"\\]|\\.)*"|'[^']*')`, "gi"),
    `$1"${REDACTED}"`,
  ],
  // NAME=value (env, query strings, CLI flags --api-key=value)
  [
    new RegExp(
      String.raw`((?:^|[\s?&;,"'(])-{0,2}${SECRET_NAME}=)("[^"]*"|'[^']*'|[^\s&;,"')]+)`,
      "gim",
    ),
    `$1${REDACTED}`,
  ],
  // Well-known token shapes.
  [/\bsk-ant-[A-Za-z0-9_-]{8,}/g, REDACTED],
  [/\bsk-(?:proj-|svcacct-|admin-)?[A-Za-z0-9_-]{16,}/g, REDACTED],
  [/\bxai-[A-Za-z0-9_-]{16,}/g, REDACTED],
  [/\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})/g, REDACTED],
  [/\bxox[abposr]-[A-Za-z0-9-]{10,}/g, REDACTED],
  [/\bAKIA[0-9A-Z]{16}\b/g, REDACTED],
  [/\bAIza[0-9A-Za-z_-]{35}\b/g, REDACTED],
  [/\bkey_[A-Za-z0-9]{24,}\b/g, REDACTED],
  [/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g, REDACTED],
  // Generic high-entropy runs: mixed case and a digit, 32+ characters. Spares hex digests,
  // Nix store hashes (lower case base32), versions and paths.
  [
    /(?<![A-Za-z0-9_+/=-])(?=[A-Za-z0-9_+/=-]{32,})(?=[^\s]*[a-z])(?=[^\s]*[A-Z])(?=[^\s]*[0-9])[A-Za-z0-9_+/=-]{32,}/g,
    REDACTED,
  ],
];

const secretKey = new RegExp(String.raw`^${SECRET_NAME}$`, "i");

const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g;

const capCodePoints = (text: string, max: number) => {
  const points = Array.from(text);
  return points.length <= max ? text : `${points.slice(0, max - 1).join("")}…`;
};

export interface RedactOptions {
  /** J8: host records publish labels and fingerprints, not emails, unless the owner allows them. */
  readonly allowEmails?: boolean;
  readonly maxChars?: number;
}

export const redactText = (text: string, options: RedactOptions = {}): string => {
  let result = text;
  for (const [pattern, replacement] of RULES) {
    result = result.replace(pattern, replacement as string);
  }
  if (options.allowEmails !== true) result = result.replace(EMAIL, REDACTED_EMAIL);
  return capCodePoints(result, options.maxChars ?? REDACTED_DETAIL_MAX_CHARS);
};

/** Facts are short neutral values; keys that name a secret lose their value outright. */
export const redactFacts = (
  facts: Readonly<Record<string, string>>,
  options: RedactOptions = {},
): Record<string, string> => {
  const out: Record<string, string> = {};
  let entries = 0;
  for (const [rawKey, value] of Object.entries(facts)) {
    if (entries >= REDACTED_FACTS_MAX_ENTRIES) break;
    const key = capCodePoints(rawKey.trim(), REDACTED_FACT_KEY_MAX_CHARS);
    // Descriptor facts are trimmed, non-empty strings: drop what would not decode.
    const redacted = secretKey.test(rawKey)
      ? REDACTED
      : redactText(value.trim(), {
          ...options,
          maxChars: options.maxChars ?? REDACTED_FACT_MAX_CHARS,
        }).trim();
    if (key.length === 0 || redacted.length === 0) continue;
    out[key] = redacted;
    entries += 1;
  }
  return out;
};
