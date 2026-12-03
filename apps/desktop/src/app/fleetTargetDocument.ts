/** The host-list document loaded at startup. Null keeps the compile-time pin. */
let current: string | null = null;

export function rememberFleetTargetDocument(raw: string | null): void {
  current = raw;
}

export function currentFleetTargetDocument(): string | null {
  return current;
}
