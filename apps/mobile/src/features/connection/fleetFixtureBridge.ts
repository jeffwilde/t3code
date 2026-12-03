import Constants from "expo-constants";

const FIXTURE_PACKAGE = "com.t3tools.t3code.dev";
const DEVICE_HOST = "10.0.2.2";

/** Presentation proxies keep the approved https origin. Grants stay on their own ports. p1 uses 14204. */
const HOSTS: Record<string, { readonly app: number; readonly grant: number }> = {
  "macked.bee-lime.ts.net": { app: 14201, grant: 14111 },
  "apex.bee-lime.ts.net": { app: 14202, grant: 14112 },
  "mack.bee-lime.ts.net": { app: 14203, grant: 14113 },
  "p1.bee-lime.ts.net": { app: 14204, grant: 14114 },
  // Unsaved grant probe. There is no T3 server behind the app port.
  "q503.bee-lime.ts.net": { app: 14105, grant: 14115 },
};

function rewrite(raw: string): string {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return raw;
  }
  const host = url.hostname;
  if (host.endsWith(".bee-lime.ts.net")) {
    const mapped = HOSTS[host];
    if (!mapped) throw new Error("Fixture bridge refused an unmapped fleet host.");
    const port = url.port === "8446" ? mapped.grant : mapped.app;
    const protocol = url.protocol === "wss:" ? "ws:" : "http:";
    return `${protocol}//${DEVICE_HOST}:${port}${url.pathname}${url.search}${url.hash}`;
  }
  if (
    host === "robo.ai" ||
    host.endsWith(".robo.ai") ||
    host === "robo-ai.workers.dev" ||
    host.endsWith(".robo-ai.workers.dev")
  ) {
    throw new Error("Fixture bridge refused a production host.");
  }
  return raw;
}

/**
 * Sends the approved fleet names to loopback fixtures. It does nothing unless
 * this development build opted in, and it never forwards those names onward.
 */
const INSTALLED = "__t3FleetFixtureBridge";

export function installFleetFixtureBridge(): void {
  if ((globalThis as { [INSTALLED]?: boolean })[INSTALLED] === true) return;
  const extra = Constants.expoConfig?.extra as { readonly fleetFixture?: boolean } | undefined;
  if (extra?.fleetFixture !== true) return;
  const configured = Constants.expoConfig?.android?.package;
  if (configured !== FIXTURE_PACKAGE) {
    throw new Error("Fixture bridge refused a non-development package.");
  }
  const originalFetch = globalThis.fetch.bind(globalThis);
  globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    if (typeof input === "string" || input instanceof URL) {
      return originalFetch(rewrite(input.toString()), init);
    }
    return originalFetch(new Request(rewrite(input.url), input), init);
  }) as typeof fetch;

  const OriginalWebSocket = globalThis.WebSocket;
  function FixtureWebSocket(
    url: string | URL,
    protocols?: string | string[],
  ): WebSocket {
    const next = rewrite(typeof url === "string" ? url : url.toString());
    if (protocols === undefined) return new OriginalWebSocket(next);
    return new OriginalWebSocket(next, protocols);
  }
  FixtureWebSocket.prototype = OriginalWebSocket.prototype;
  Object.assign(FixtureWebSocket, OriginalWebSocket);
  globalThis.WebSocket = FixtureWebSocket as unknown as typeof WebSocket;
  (globalThis as { [INSTALLED]?: boolean })[INSTALLED] = true;
}

// Install as this module evaluates. The connection runtime captures fetch at import time.
installFleetFixtureBridge();
