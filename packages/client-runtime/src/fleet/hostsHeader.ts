import { mFallback, msg, type M } from "gt-i18n";

import { compareVersions } from "./needsAttention.ts";

/**
 * An agent page's Hosts header: "Hosts · Codex 0.172.0", and "· 0.174.0 available" when any host
 * knows of a newer version than the fleet runs.
 */
export function hostsHeaderText(
  agent: string,
  version: string | undefined,
  latest: ReadonlyArray<string>,
  resolve: M = mFallback,
): string {
  if (version === undefined) return resolve(msg`Hosts`);
  const newest = [...latest].sort(compareVersions).at(-1);
  return newest !== undefined && compareVersions(newest, version) > 0
    ? resolve(msg`Hosts · ${{ agent }} ${{ version }} · ${{ latest: newest }} available`)
    : resolve(msg`Hosts · ${{ agent }} ${{ version }}`);
}
