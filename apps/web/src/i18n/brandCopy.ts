import { fleetPrivateWeb } from "../fleetPrivate";

const VENDOR_PRODUCT = "T3 Code";
const FLEET_PRODUCT = "RoboCode";

// A fleet client runs no agents of its own; hosts do. Nothing sends the user to a terminal (S1, S3).
const FLEET_SENTENCES = new Map<string, string>([
  ["Not installed on this machine.", "Not installed on this host."],
  ["Device unavailable", "Host unavailable"],
  ["No connected devices", "No connected hosts"],
  [
    "Reconnect this device to set up its provider, or select another device.",
    "Reconnect this host to set up its agent, or choose another host.",
  ],
  [
    "This provider instance is no longer available on this device.",
    "This agent is no longer available on this host.",
  ],
  [
    "Folders can only be referenced on a server running on this computer",
    "Choose folders from the host's own files",
  ],
  [
    "Connect an execution environment before configuring providers.",
    "Add a host before setting up agents.",
  ],
  [
    "Run it in a terminal when you are ready to update.",
    "Use Fix on the agent to update it from the app.",
  ],
]);

const FLEET_PHRASES: ReadonlyArray<readonly [RegExp, string]> = [
  [/ \(Local\)/g, ""],
  [/,? or t3 pair\b/g, ""],
  // The triage fallback: the sentence names a command to run elsewhere.
  [/\s*(?:Run [^.]*? )?in a terminal on that machine instead\./g, ""],
];

function fleetCopy(text: string): string {
  let next = FLEET_SENTENCES.get(text) ?? text;
  for (const [pattern, replacement] of FLEET_PHRASES) next = next.replace(pattern, replacement);
  return next.replaceAll(VENDOR_PRODUCT, FLEET_PRODUCT);
}

/** Fleet UI says RoboCode and hosts. Vendor copy stays T3 Code, including translated sentences. */
export function brand(text: string): string {
  return fleetPrivateWeb ? fleetCopy(text) : text;
}
