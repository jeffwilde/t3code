/**
 * Links in a CLI's terminal output, as a provider sign-in prints them. Claude Code prints its
 * page as an OSC 8 hyperlink (`ESC ]8;;URL BEL text ESC ]8;; BEL`) and lays text out with cursor
 * moves instead of spaces, so the raw bytes are neither a URL nor readable text.
 */

const ESC = "\u001b";
const BEL = "\u0007";
// OSC 8 hyperlink start: ESC ] 8 ; params ; URI, ended by BEL or ESC \.
const OSC8 = new RegExp(
  `${ESC}\\]8;[^;${BEL}${ESC}]*;([^${BEL}${ESC}]*)(?:${BEL}|${ESC}\\\\)`,
  "g",
);
const OSC = new RegExp(`${ESC}\\][^${BEL}${ESC}]*(?:${BEL}|${ESC}\\\\)`, "g");
// Cursor-forward and column moves stand for spaces in Ink's layout.
const CURSOR_SPACING = new RegExp(`${ESC}\\[[0-9]*[CG]`, "g");
const CSI = new RegExp(`${ESC}\\[[0-?]*[ -/]*[@-~]`, "g");
const OTHER_ESCAPE = new RegExp(`${ESC}[@-Z\\\\-_]?`, "g");
const CONTROLS = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g;
const URL_TEXT = /https:\/\/[^\s<>"'`]+/g;
// A URL hard-wrapped at the terminal width: its line ends in the URL and the next line is one
// unbroken run of URL characters that reads as more URL (a query or path piece), so a code
// printed on the line after a link ("ABCD-1234") is never glued onto it.
const WRAPPED =
  /(https:\/\/[^\s<>"'`]+)\r*\n[ \t]*([A-Za-z0-9%&=?_\-.~/#+:@!$*,;]*[%&=?/#][A-Za-z0-9%&=?_\-.~/#+:@!$*,;]*)(?=\r*\n|$)/;

/** The text a person would read: escape sequences gone, cursor moves read as spaces. */
export function plainTerminalText(raw: string): string {
  return raw
    .replace(OSC, "")
    .replace(CURSOR_SPACING, " ")
    .replace(CSI, "")
    .replace(OTHER_ESCAPE, "")
    .replace(CONTROLS, "");
}

/** A well-formed https URL with no credentials or control bytes, or undefined. */
export function wellFormedHttpsUrl(value: string): string | undefined {
  const trimmed = value.trim().replace(/[),.;]+$/g, "");
  if (trimmed.length === 0 || trimmed.length > 8192 || /[\u0000-\u001f\u007f\s]/.test(trimmed)) {
    return undefined;
  }
  try {
    const url = new URL(trimmed);
    if (url.protocol !== "https:" || url.username || url.password || !url.hostname)
      return undefined;
    return url.toString();
  } catch {
    return undefined;
  }
}

/**
 * Every https link in the output, in order and without repeats: OSC 8 targets first, then links in
 * the plain text, with hard-wrapped ones joined. A plain-text link that runs to the very end of
 * `raw` may still be arriving, so it counts only once `complete` is set.
 */
export function terminalLinks(
  raw: string,
  options: { readonly complete?: boolean } = {},
): string[] {
  const links: string[] = [];
  const add = (candidate: string) => {
    const url = wellFormedHttpsUrl(candidate);
    if (url !== undefined && !links.includes(url)) links.push(url);
  };
  for (const match of raw.matchAll(OSC8)) if (match[1]) add(match[1]);
  let text = plainTerminalText(raw);
  for (let joined = text.replace(WRAPPED, "$1$2"); joined !== text;) {
    text = joined;
    joined = text.replace(WRAPPED, "$1$2");
  }
  for (const match of text.matchAll(URL_TEXT)) {
    const end = (match.index ?? 0) + match[0].length;
    if (!options.complete && end >= text.length) continue;
    add(match[0]);
  }
  return links;
}
