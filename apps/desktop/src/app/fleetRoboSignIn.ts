// @effect-diagnostics nodeBuiltinImport:off globalTimers:off - User-initiated loopback uses a bounded Node listener.
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodeHttp from "node:http";
import * as NodePath from "node:path";

import { prepareRoboDesktopAuth } from "@t3tools/client-runtime/fleet/robo-desktop-auth";
import { verifyRoboIdentity } from "@t3tools/client-runtime/fleet/verify-robo";
import type { FleetRoboConfig } from "@t3tools/shared/fleetRoboConfig";

import {
  clearVerifiedFleetIdentity,
  currentFleetIdentity,
  decodeFleetIdentity,
  encodeFleetIdentity,
  rememberVerifiedFleetIdentity,
  type VerifiedFleetIdentity,
} from "./fleetRoboSession.ts";
import { fleetRoboConfig } from "./fleetClientBootstrap.ts";
import { decryptMockKeychainString } from "./mockKeychainCiphertext.ts";

const ACCESS_SECRET = "fleet-robo-access";
const REFRESH_SECRET = "fleet-robo-refresh";
const IDENTITY_SECRET = "fleet-robo-identity";

export interface FleetSecretStore {
  put(name: string, value: string): Promise<void>;
  get(name: string): Promise<string | null>;
}

/** Persist Robo tokens in the fleet state directory. Files are owner-only and do not use the macOS keychain. */
export async function fileFleetSecretStore(stateDir: string): Promise<FleetSecretStore> {
  const directory = NodePath.join(stateDir, "fleet-robo");
  return {
    async put(name, value) {
      await NodeFSP.mkdir(directory, { recursive: true, mode: 0o700 });
      const destination = NodePath.join(directory, name);
      const temporary = NodePath.join(
        directory,
        `${NodeCrypto.randomBytes(8).toString("hex")}.tmp`,
      );
      await NodeFSP.writeFile(temporary, value, { mode: 0o600 });
      await NodeFSP.rename(temporary, destination);
    },
    async get(name) {
      try {
        return await NodeFSP.readFile(NodePath.join(directory, name), "utf8");
      } catch {
        return null;
      }
    },
  };
}

// What an older build left in plain text: printable ASCII. A sealed blob almost never is.
const LEGACY_PLAINTEXT = /^[\x20-\x7e]*$/;

/** Persist Robo tokens with Electron safeStorage. The plaintext is not written. */
async function electronFleetSecretStore(stateDir: string): Promise<FleetSecretStore> {
  const { safeStorage } = await import("electron");
  const directory = NodePath.join(stateDir, "fleet-robo");
  const store: FleetSecretStore = {
    async put(name, value) {
      if (!safeStorage.isEncryptionAvailable()) throw new Error("Secure storage is unavailable.");
      await NodeFSP.mkdir(directory, { recursive: true, mode: 0o700 });
      const destination = NodePath.join(directory, name);
      const temporary = NodePath.join(
        directory,
        `${NodeCrypto.randomBytes(8).toString("hex")}.tmp`,
      );
      await NodeFSP.writeFile(temporary, safeStorage.encryptString(value), { mode: 0o600 });
      await NodeFSP.rename(temporary, destination);
    },
    async get(name) {
      let sealed: Buffer;
      try {
        sealed = await NodeFSP.readFile(NodePath.join(directory, name));
      } catch {
        return null;
      }
      // Left in plain text by an older build. The macOS keychain's decrypt hands back data
      // without its "v10" prefix unchanged, so check first: seal it now and the plaintext is gone.
      const text = sealed.toString("utf8");
      if (LEGACY_PLAINTEXT.test(text)) {
        await store.put(name, text).catch(() => undefined);
        return text;
      }
      try {
        return safeStorage.decryptString(sealed);
      } catch {
        // Sealed by a build that ran on the mock keychain: reseal it under the real one.
        const legacy = decryptMockKeychainString(sealed);
        if (legacy !== null) await store.put(name, legacy).catch(() => undefined);
        return legacy;
      }
    },
  };
  return store;
}

/**
 * Robo tokens sealed with Electron safeStorage (the platform's protected store). A token an older
 * build left in plain text is sealed on first read, so nobody is signed out. Where the platform
 * has no protected store, the owner-only files stay in use.
 */
export async function fleetSecretStore(stateDir: string): Promise<FleetSecretStore> {
  const { safeStorage } = await import("electron");
  if (!safeStorage.isEncryptionAvailable()) return fileFleetSecretStore(stateDir);
  return electronFleetSecretStore(stateDir);
}

/** Restore a sealed subject after restart. A missing or unreadable record leaves sign-in empty. */
/** Forgets this app's Robo sign-in: the stored tokens and the identity they proved. */
export async function forgetFleetRoboSignIn(store: FleetSecretStore): Promise<void> {
  await store.put(ACCESS_SECRET, "");
  await store.put(REFRESH_SECRET, "");
  await store.put(IDENTITY_SECRET, "");
  clearVerifiedFleetIdentity();
}

export async function restoreFleetIdentity(input: {
  readonly store: FleetSecretStore;
  readonly nowMs: number;
  readonly audience: string;
}): Promise<VerifiedFleetIdentity | null> {
  const raw = await input.store.get(IDENTITY_SECRET);
  const identity = raw === null ? null : decodeFleetIdentity(raw, input.nowMs, input.audience);
  if (identity === null) {
    clearVerifiedFleetIdentity();
    return null;
  }
  rememberVerifiedFleetIdentity(identity);
  return identity;
}

function html(status: number, body: string, response: NodeHttp.ServerResponse): void {
  response.setHeader("cache-control", "no-store");
  response.setHeader("referrer-policy", "no-referrer");
  response.setHeader("x-content-type-options", "nosniff");
  response.setHeader(
    "content-security-policy",
    "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'",
  );
  response.writeHead(status, { "content-type": "text/html; charset=utf-8" }).end(body);
}

const RETURN_PAGE =
  '<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><title>T3 Code</title></head><body><main><h1>Return to T3 Code</h1><p>Your sign-in response has been received. You can close this tab.</p></main></body></html>';

function issuedResourceToken(
  body: unknown,
  audience: string,
): { readonly accessToken: string; readonly refreshToken: string } | null {
  if (typeof body !== "object" || body === null) return null;
  const record = body as Record<string, unknown>;
  const tokens = record.resource_tokens;
  if (typeof tokens !== "object" || tokens === null) return null;
  const accessToken = (tokens as Record<string, unknown>)[audience];
  const refreshToken = record.refresh_token;
  if (typeof accessToken !== "string" || accessToken.length === 0) return null;
  if (typeof refreshToken !== "string" || refreshToken.length < 16 || /\s/.test(refreshToken)) {
    return null;
  }
  return { accessToken, refreshToken };
}

/**
 * Exchange a stored refresh token. The access token is resource_tokens[audience].
 * The replacement refresh token is stored before the access token is used.
 * A 400 or 401 discards the session.
 */
export async function refreshFleetRoboAccess(input: {
  readonly store: FleetSecretStore;
  readonly config: FleetRoboConfig;
  readonly fetchImpl?: typeof fetch;
  readonly now?: () => number;
}): Promise<VerifiedFleetIdentity | null> {
  const refreshToken = await input.store.get(REFRESH_SECRET);
  if (
    refreshToken === null ||
    refreshToken.length < 16 ||
    refreshToken.trim() !== refreshToken ||
    /\s/.test(refreshToken)
  ) {
    return null;
  }
  let response: Response;
  try {
    response = await (input.fetchImpl ?? fetch)(new URL("/token", input.config.issuer), {
      method: "POST",
      redirect: "error",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "refresh_token",
        client_id: input.config.clientId,
        refresh_token: refreshToken,
        resource: input.config.audience,
      }),
    });
  } catch {
    return null;
  }
  if (response.status === 400 || response.status === 401) {
    await input.store.put(ACCESS_SECRET, "");
    await input.store.put(REFRESH_SECRET, "");
    await input.store.put(IDENTITY_SECRET, "");
    clearVerifiedFleetIdentity();
    return null;
  }
  if (!response.ok) return null;
  let body: unknown;
  try {
    body = await response.json();
  } catch {
    return null;
  }
  const issued = issuedResourceToken(body, input.config.audience);
  if (issued === null) return null;
  await input.store.put(REFRESH_SECRET, issued.refreshToken);
  const now = input.now ?? Date.now;
  try {
    const identity = await verifyRoboIdentity({
      token: issued.accessToken,
      issuer: input.config.issuer,
      audience: input.config.audience,
      now,
      fetchJwks: async (url) => {
        if (url !== `${input.config.issuer}/jwks.json`)
          throw new Error("Robo signing keys unavailable");
        return (input.fetchImpl ?? fetch)(url);
      },
    });
    await input.store.put(ACCESS_SECRET, issued.accessToken);
    await input.store.put(IDENTITY_SECRET, encodeFleetIdentity(identity));
    rememberVerifiedFleetIdentity(identity);
    return identity;
  } catch {
    return null;
  }
}

/**
 * Open the system browser for Robo PKCE. Nothing is stored until the token
 * verifies. Authorization URLs, codes, and tokens are not logged.
 */
export async function startFleetRoboSignIn(input: {
  readonly openBrowser: (url: string) => Promise<boolean>;
  readonly store: FleetSecretStore;
  readonly config?: FleetRoboConfig | null;
  readonly fetchImpl?: typeof fetch;
  readonly now?: () => number;
  readonly timeoutMs?: number;
  readonly signal?: AbortSignal;
}): Promise<VerifiedFleetIdentity> {
  const config = input.config === undefined ? fleetRoboConfig() : input.config;
  if (config === null) throw new Error("Fleet identity is not configured.");
  const now = input.now ?? Date.now;
  const previous = currentFleetIdentity(now());
  const pending = Promise.withResolvers<string>();
  void pending.promise.catch(() => undefined);
  let flow: Awaited<ReturnType<typeof prepareRoboDesktopAuth>> | null = null;
  let redirectUri = "";
  let accepted = false;
  const server = NodeHttp.createServer((request, response) => {
    if (flow === null || request.method !== "GET" || !request.url) {
      html(400, "This response does not belong to the active sign-in.", response);
      return;
    }
    const callback = new URL(request.url, redirectUri).href;
    if (accepted || !flow.matchesCallback(callback)) {
      html(400, "This response does not belong to the active sign-in.", response);
      return;
    }
    accepted = true;
    pending.resolve(callback);
    html(200, RETURN_PAGE, response);
  });
  const timer = setTimeout(
    () => pending.reject(new Error("Sign-in expired. Try again.")),
    input.timeoutMs ?? 300_000,
  );
  timer.unref?.();
  const onAbort = () => pending.reject(new Error("Sign-in cancelled on this computer."));
  input.signal?.addEventListener("abort", onAbort, { once: true });
  let stored = false;
  try {
    if (input.signal?.aborted) throw new Error("Sign-in cancelled on this computer.");
    await new Promise<void>((resolve, reject) => {
      server.once("error", () => reject(new Error("Could not open the local sign-in callback.")));
      server.listen(0, "127.0.0.1", resolve);
    });
    const address = server.address();
    if (address === null || typeof address === "string") {
      throw new Error("Could not open the local sign-in callback.");
    }
    redirectUri = `http://127.0.0.1:${address.port}/native/t3`;
    flow = await prepareRoboDesktopAuth({
      issuer: config.issuer,
      clientId: config.clientId,
      audience: config.audience,
      redirectUri,
      ...(input.fetchImpl ? { fetchImpl: input.fetchImpl } : {}),
    });
    const opened = await input.openBrowser(flow.authorizationUrl);
    if (!opened) throw new Error("Could not open your sign-in browser.");
    const active = flow;
    const tokens = await active.complete(await pending.promise, input.signal);
    const issuer = config.issuer;
    const identity = await verifyRoboIdentity({
      token: tokens.accessToken,
      issuer,
      audience: config.audience,
      now,
      fetchJwks: async (url) => {
        if (url !== `${issuer}/jwks.json`) throw new Error("Robo signing keys unavailable");
        return (input.fetchImpl ?? fetch)(url);
      },
    });
    await input.store.put(ACCESS_SECRET, tokens.accessToken);
    if (tokens.refreshToken !== null) await input.store.put(REFRESH_SECRET, tokens.refreshToken);
    await input.store.put(IDENTITY_SECRET, encodeFleetIdentity(identity));
    rememberVerifiedFleetIdentity(identity);
    stored = true;
    return identity;
  } catch (error) {
    if (!stored) {
      if (previous) rememberVerifiedFleetIdentity(previous);
      else clearVerifiedFleetIdentity();
    }
    throw error;
  } finally {
    clearTimeout(timer);
    input.signal?.removeEventListener("abort", onAbort);
    server.closeAllConnections?.();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}
