const STORE_PREFIX = "/nix/store/";

/** A content-addressed store path. A host row never shows one. */
export function isNixStorePath(path: string): boolean {
  return path === "/nix/store" || path.startsWith(STORE_PREFIX);
}

/**
 * The absolute binary a host row may name. A relative command is the fleet
 * default and is omitted. A Nix store path is omitted too.
 */
export function shownBinaryPath(configured: unknown): string | null {
  if (typeof configured !== "string" || !configured.startsWith("/")) return null;
  if (isNixStorePath(configured)) return null;
  return configured;
}

/** Settings name an absolute binary, including a store path the row must not show. */
export function hasAbsoluteBinaryPath(configured: unknown): boolean {
  return typeof configured === "string" && configured.startsWith("/");
}

/**
 * Menu text for another install. A store path is replaced by its version, or
 * by `unnamed` when the version is unknown.
 */
export function shownInstallTitle(label: string, version: string | null, unnamed: string): string {
  if (isNixStorePath(label)) return version ?? unnamed;
  return version === null ? label : `${label} ${version}`;
}
