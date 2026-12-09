#!/usr/bin/env node
// @effect-diagnostics nodeBuiltinImport:off - This probe is a Node script, same as the other scripts in this directory.

import { writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { WS_METHODS } from "@t3tools/contracts";
import * as NodeHttpClient from "@effect/platform-node/NodeHttpClient";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schedule from "effect/Schedule";
import * as RpcClient from "effect/rpc/RpcClient";
import * as RpcSerialization from "effect/rpc/RpcSerialization";
import * as Socket from "effect/socket/Socket";

import {
  bootstrapRemoteBearerSession,
  resolveRemoteWebSocketConnectionUrl,
} from "../packages/client-runtime/src/authorization/remote.ts";
import { appendOrchestrationProtocol } from "../packages/client-runtime/src/connection/compatibility.ts";
import { makeWsRpcProtocolClient, PING_TIMEOUT } from "../packages/client-runtime/src/rpc/protocol.ts";
import { parsePairingUrl, projectUsageProbe } from "./usage-probe-check.ts";

function argument(flag: string, argv: ReadonlyArray<string>): string | undefined {
  const index = argv.indexOf(flag);
  return index === -1 ? undefined : argv[index + 1];
}

function safeText(error: unknown, secret: string): string {
  const text = error instanceof Error ? error.message : String(error);
  return secret.length > 0 ? text.split(secret).join("[redacted]") : text;
}

const readConfig = (pairingUrl: string) =>
  Effect.gen(function* () {
    const target = parsePairingUrl(pairingUrl);
    const access = yield* bootstrapRemoteBearerSession({
      httpBaseUrl: target.httpBaseUrl,
      credential: target.credential,
      clientMetadata: {
        label: "usage-probe",
        deviceType: "desktop",
        os: "macOS",
        surface: "desktop",
      },
    });
    const ticketUrl = yield* resolveRemoteWebSocketConnectionUrl({
      wsBaseUrl: target.wsBaseUrl,
      httpBaseUrl: target.httpBaseUrl,
      bearerToken: access.access_token,
      connectionMethod: "direct",
      clientMetadata: { label: "usage-probe", deviceType: "desktop", os: "macOS", surface: "desktop" },
    });
    const socketUrl = appendOrchestrationProtocol(ticketUrl);
    return yield* Effect.scoped(
      Effect.gen(function* () {
        const protocolContext = yield* Layer.build(
          Layer.effect(
            RpcClient.Protocol,
            RpcClient.makeProtocolSocket({
              pingTimeout: PING_TIMEOUT,
              retryTransientErrors: false,
              retryPolicy: Schedule.recurs(0),
            }),
          ).pipe(
            Layer.provide(
              Layer.mergeAll(
                Socket.layerWebSocket(socketUrl).pipe(
                  Layer.provide(
                    Layer.succeed(Socket.WebSocketConstructor, (url: string) => new WebSocket(url)),
                  ),
                ),
                RpcSerialization.layerJson,
              ),
            ),
          ),
        );
        const client = yield* makeWsRpcProtocolClient.pipe(Effect.provide(protocolContext));
        return yield* client[WS_METHODS.serverGetConfig]({});
      }),
    );
  }).pipe(Effect.provide(NodeHttpClient.layerUndici));

async function main() {
  const argv = process.argv.slice(2);
  const pairingUrl = argument("--pairing-url", argv);
  const out = argument("--out", argv);
  const host = argument("--host", argv);
  if (!pairingUrl || !out) {
    process.stderr.write(
      "usage: node scripts/usage-probe.ts --pairing-url <url from t3 pair> --out <file> [--host <name>]\n",
    );
    process.exitCode = 1;
    return;
  }
  let secret = "";
  try {
    secret = parsePairingUrl(pairingUrl).credential;
    const config = await Effect.runPromise(readConfig(pairingUrl));
    const probe = projectUsageProbe(config, {
      origin: parsePairingUrl(pairingUrl).origin,
      readAt: new Date().toISOString(),
      ...(host ? { host } : {}),
    });
    writeFileSync(out, `${JSON.stringify(probe, null, 2)}\n`);
  } catch (error) {
    process.stderr.write(`Could not read the server config. ${safeText(error, secret)}\n`);
    process.exitCode = 1;
  }
}

if (process.argv[1] && resolve(fileURLToPath(import.meta.url)) === resolve(process.argv[1])) {
  await main();
}
