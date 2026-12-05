/** One order everywhere, whatever each host or agent reports: status never reorders a list. */

/** Agents always read in this order; any other agent follows, by name. */
export const AGENT_ORDER: ReadonlyArray<string> = [
  "Claude",
  "Codex",
  "Grok Build",
  "Mistral Vibe",
  "OpenCode",
  "Pi",
];

export const compareAgentLabels = (left: string, right: string): number => {
  const rank = (label: string) => {
    const index = AGENT_ORDER.indexOf(label);
    return index === -1 ? AGENT_ORDER.length : index;
  };
  return rank(left) - rank(right) || left.localeCompare(right);
};

/** Hosts always read alphabetically: apex, mack, macked, p1. */
export const compareHostNames = (left: string, right: string): number =>
  left.toLowerCase().localeCompare(right.toLowerCase());

export const sortHostNames = (names: ReadonlyArray<string>): ReadonlyArray<string> =>
  [...names].sort(compareHostNames);
