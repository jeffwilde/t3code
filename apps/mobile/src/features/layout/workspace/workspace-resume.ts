/** A saved in-app path. `..`, a scheme, and anything that is not a route are dropped. */
export function safeResumePath(path: string): string | undefined {
  if (path.length === 0 || path.length > 2048) return undefined;
  if (!path.startsWith("/") || path.startsWith("//")) return undefined;
  if (path.includes("\\") || path.includes("://")) return undefined;
  if (/[\u0000-\u001f\u007f\s]/.test(path)) return undefined;
  const pathname = path.split(/[?#]/)[0] ?? path;
  if (pathname.split("/").includes("..")) return undefined;
  return path;
}

/**
 * The page a phone reopens. Home and an empty path open the list. A window with columns does not
 * use this; it reopens the remembered chat beside the list.
 */
export function compactResumeTarget(path: string | undefined): string | null {
  if (path === undefined) return null;
  const safe = safeResumePath(path);
  if (safe === undefined || safe === "/" || safe === "/home") return null;
  return safe;
}
