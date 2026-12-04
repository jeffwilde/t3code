/** Robo Shared Diagnostics is Android-only; other platforms and tests record nothing. */
export interface RoboDiagnosticsStatus {
  /** Robo Apps, which carries the reports, is installed on this phone. */
  readonly brokerInstalled: boolean;
  readonly ready: boolean;
  /** 0 before the first delivery, 200 delivered, 403 broker missing or untrusted, 503 retrying. */
  readonly lastDeliveryStatus: number;
  readonly queuedEvents: number;
  readonly pendingBatch: boolean;
  readonly droppedEvents: number;
}

export interface NativeRoboDiagnostics {
  event(kind: string, data: string, operationId: string | null): boolean;
  setSnapshot(data: string): boolean;
  status(): RoboDiagnosticsStatus | null;
  openSupport(): boolean;
  addListener(event: "onRefresh", listener: () => void): { remove(): void };
}

export const roboDiagnosticsNative: NativeRoboDiagnostics | null = null;
