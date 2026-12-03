// @effect-diagnostics nodeBuiltinImport:off -- Effect's crypto has no ECDSA key pairs or signing.
/**
 * Fleet test hosts: each a real fleet core over its own state directory, settings and policy,
 * joined to the others by an in-process network; and an owner client with one device key that
 * registers it on hosts and signs approvals the way the apps do.
 */
import * as NodeCrypto from "node:crypto";

import * as NodeCryptoLayer from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  AuthAdministrativeClientScopes,
  AuthSessionId,
  EnvironmentHttpApi,
  EnvironmentId,
  FleetError,
  type AuthEnvironmentScope,
  type ChangePolicy,
  type ConfigOwnership,
  type ExecutionEnvironmentDescriptor,
  type ManagedPolicyDocument,
  type ServerProvider,
} from "@t3tools/contracts";
import type { DpopPublicJwk } from "@t3tools/shared/dpop";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Etag from "effect/http/Etag";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as HttpPlatform from "effect/http/HttpPlatform";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpApi from "effect/http-api/HttpApi";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as SessionStore from "../auth/SessionStore.ts";
import * as ServerConfig from "../config.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as InstallationService from "../installation/InstallationService.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as FleetApprovalKeys from "./FleetApprovalKeys.ts";
import { FLEET_APPROVAL_TYP, type FleetApprovalPayload } from "./fleetApproval.ts";
import * as FleetCredentials from "./FleetCredentials.ts";
import * as FleetDelivery from "./FleetDelivery.ts";
import * as FleetHostKeys from "./FleetHostKeys.ts";
import * as FleetHostRecords from "./FleetHostRecords.ts";
import * as FleetHttp from "./http.ts";
import * as FleetService from "./FleetService.ts";
import * as FleetTransport from "./FleetTransport.ts";

export interface TestHostOptions {
  readonly name: string;
  readonly configOwnership?: ConfigOwnership;
  readonly changePolicy?: ChangePolicy;
  readonly policy?: ManagedPolicyDocument;
  readonly providers?: ReadonlyArray<ServerProvider>;
  /** Stand-ins for a provider stream's credential store and custodian token source. */
  readonly credentialMethods?: FleetCredentials.FleetCredentialMethods["Service"];
  readonly custodian?: FleetCredentials.FleetBrokerCustodian["Service"];
  /** Provider-side seams built over this host's settings, as the server's glue layers are. */
  readonly providerLayer?:
    | Layer.Layer<
        FleetCredentials.FleetCredentialMethods,
        never,
        ServerSettings.ServerSettingsService
      >
    | Layer.Layer<
        FleetCredentials.FleetBrokerCustodian,
        never,
        ServerSettings.ServerSettingsService
      >
    | Layer.Layer<FleetCredentials.FleetCredentialSeams>;
  /** `http` sends every fleet call through the members' real fleet API handlers. */
  readonly transport?: "in-process" | "http";
}

interface WebHandler {
  readonly environmentId: EnvironmentId;
  readonly handle: (request: Request) => Promise<Response>;
}

/** The fleet API of every HTTP test host, by the host name in its pinned origin. */
const webHandlers = new WeakMap<FleetTransport.InProcessFleetNetwork, Map<string, WebHandler>>();

const handlersOf = (network: FleetTransport.InProcessFleetNetwork) => {
  let handlers = webHandlers.get(network);
  if (handlers === undefined) {
    handlers = new Map();
    webHandlers.set(network, handlers);
  }
  return handlers;
};

/** Calls the handler for the request's host, or fails as an unreachable address would. */
export const fleetTestHttpClient = (network: FleetTransport.InProcessFleetNetwork) =>
  HttpClient.make((request) =>
    Effect.gen(function* () {
      const url = new URL(request.url);
      const handler = handlersOf(network).get(url.host);
      if (handler === undefined || network.endpoint(handler.environmentId) === undefined) {
        // As an unreachable host looks to the transport: an error answer, never a crash.
        return HttpClientResponse.fromWeb(request, new Response(null, { status: 503 }));
      }
      const body = request.body._tag === "Uint8Array" ? request.body.body : undefined;
      const response = yield* Effect.promise(() =>
        handler.handle(
          new Request(url, {
            method: request.method,
            // A web Request has no Host of its own; the server reads it as a real one would.
            headers: { ...(request.headers as Record<string, string>), host: url.host },
            ...(body === undefined ? {} : { body: new Uint8Array(body) }),
          }),
        ),
      );
      return HttpClientResponse.fromWeb(request, response);
    }),
  );

class FleetTestApi extends HttpApi.make("environment").add(EnvironmentHttpApi.groups.fleet) {}

/** This host's fleet API as a web handler, reachable at its test origin until the scope closes. */
export const serveFleetApi = Effect.fn("fleetTestHosts.serveFleetApi")(function* (
  network: FleetTransport.InProcessFleetNetwork,
  host: TestHost,
) {
  // The handler runs outside the test's fiber; it keeps the test's clock so proofs are fresh.
  const clock = yield* Clock.Clock;
  const routes = HttpApiBuilder.layer(FleetTestApi).pipe(
    Layer.provide(FleetHttp.layer),
    Layer.provide(FleetHttp.layerPeerApi),
    Layer.provide(Layer.succeedContext(host.context)),
    Layer.provide(Layer.succeed(Clock.Clock, clock)),
    Layer.provideMerge(HttpPlatform.layer.pipe(Layer.provideMerge(Etag.layerWeak))),
    Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCryptoLayer.layer)),
  );
  const web = yield* Effect.acquireRelease(
    Effect.sync(() => HttpRouter.toWebHandler(routes, { disableLogger: true })),
    (served) => Effect.promise(() => served.dispose()),
  );
  handlersOf(network).set(`${host.name}.fleet.test`, {
    environmentId: host.environmentId,
    handle: web.handler,
  });
  return web.handler;
});

const makeHostLayer = (
  network: FleetTransport.InProcessFleetNetwork,
  environmentId: EnvironmentId,
  sessions: Map<string, ReadonlyArray<AuthEnvironmentScope>>,
  options: TestHostOptions,
) =>
  FleetService.makeLayerCore(
    options.transport === "http"
      ? FleetTransport.layerHttp.pipe(
          Layer.provide(Layer.succeed(HttpClient.HttpClient, fleetTestHttpClient(network))),
        )
      : FleetTransport.layerInProcess(network, environmentId),
    FleetHostKeys.layerEphemeral,
  ).pipe(
    // Seams built over this host's own settings; the core finds them as optional services.
    Layer.provideMerge(
      (options.providerLayer ?? Layer.empty) as Layer.Layer<
        never,
        never,
        ServerSettings.ServerSettingsService
      >,
    ),
    Layer.provideMerge(
      Layer.mergeAll(
        Layer.succeed(
          ServerEnvironment.ServerEnvironment,
          ServerEnvironment.ServerEnvironment.of({
            getEnvironmentId: Effect.succeed(environmentId),
            getDescriptor: Effect.succeed({
              environmentId,
              label: options.name,
              platform: { os: "linux", arch: "x64" },
              serverVersion: "0.0.0-test",
              capabilities: { repositoryIdentity: true },
            } as ExecutionEnvironmentDescriptor),
          }),
        ),
        // Only `read` is used by the fleet core; the cast keeps this working whichever other
        // methods InstallationService has (W2 adds `selectSkills` and `layerSnapshot`).
        Layer.succeed(InstallationService.InstallationService, {
          read: Effect.succeed({
            evidence: { executableRealPath: "/opt/t3/bin/t3", readOnly: false },
            route: undefined,
            declarationTrusted: false,
            configOwnership: options.configOwnership ?? "app-owned",
            configRepositoryPath: undefined,
            changePolicy: options.changePolicy ?? { push: "pull-request", deploy: "automatic" },
            skills: [],
          }),
        } as unknown as InstallationService.InstallationService["Service"]),
        Layer.succeed(ProviderRegistry.ProviderRegistry, {
          getProviders: Effect.succeed(options.providers ?? []),
        } as unknown as ProviderRegistry.ProviderRegistry["Service"]),
        Layer.succeed(SessionStore.SessionStore, {
          listActive: () =>
            Effect.sync(() => [...sessions].map(([sessionId, scopes]) => ({ sessionId, scopes }))),
        } as unknown as SessionStore.SessionStore["Service"]),
        ManagedPolicy.layerTest(options.policy),
        options.credentialMethods === undefined
          ? Layer.empty
          : Layer.succeed(FleetCredentials.FleetCredentialMethods, options.credentialMethods),
        options.custodian === undefined
          ? Layer.empty
          : Layer.succeed(FleetCredentials.FleetBrokerCustodian, options.custodian),
        ServerSettings.ServerSettingsService.layerTest(),
        ServerConfig.layerTest(process.cwd(), { prefix: `t3-fleet-${options.name}-` }),
      ),
    ),
    Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCryptoLayer.layer)),
  );

export type TestHostServices = Layer.Success<ReturnType<typeof makeHostLayer>>;

export interface TestHost {
  readonly environmentId: EnvironmentId;
  readonly name: string;
  /** Live sessions on this host and their scopes; tests add and revoke them. */
  readonly sessions: Map<string, ReadonlyArray<AuthEnvironmentScope>>;
  readonly context: Context.Context<TestHostServices>;
}

/** A host joined to `network`, answering deliveries and record reads as a member would. */
export const makeTestHost = Effect.fn("fleetTestHosts.makeTestHost")(function* (
  network: FleetTransport.InProcessFleetNetwork,
  options: TestHostOptions,
) {
  const environmentId = EnvironmentId.make(`host-${options.name}`);
  const sessions = new Map<string, ReadonlyArray<AuthEnvironmentScope>>();
  const context = yield* Layer.build(makeHostLayer(network, environmentId, sessions, options)).pipe(
    Effect.orDie,
  );
  const delivery = Context.get(context, FleetDelivery.FleetDelivery);
  const records = Context.get(context, FleetHostRecords.FleetHostRecords);
  const credentials = Context.get(context, FleetCredentials.FleetCredentials);
  network.register(environmentId, {
    deliver: (message, from) => delivery.deliver({ ...message, from }),
    hostRecord: records.own,
    offer: credentials.receiveOffer,
    broker: (request, from) =>
      credentials.serveBroker(request, from).pipe(
        Effect.catchTags({
          BrokerRefused: (refused) =>
            Effect.fail(new FleetError({ reason: "refused", detail: refused.detail })),
        }),
      ),
  });
  const host = { environmentId, name: options.name, sessions, context } satisfies TestHost;
  if (options.transport === "http") yield* serveFleetApi(network, host);
  return host;
});

/** This host as an owner's client reads it from the host: its address and public keys. */
export function identityOf(host: TestHost) {
  const { identity } = Context.get(host.context, FleetHostKeys.FleetHostKeys);
  return {
    environmentId: host.environmentId,
    name: host.name,
    origin: `https://${host.name}.fleet.test`,
    signing: identity.signing,
    sealing: identity.sealing,
  };
}

export const onHost = <A, E>(host: TestHost, effect: Effect.Effect<A, E, TestHostServices>) =>
  Effect.provide(effect, host.context);

/** An owner client app with one device key, holding sessions on the hosts it pairs with. */
export interface TestOwner {
  /** The device key's public half, as the apps register it. */
  readonly jwk: DpopPublicJwk;
  readonly sign: (payload: FleetApprovalPayload) => string;
  /** Opens a session on `host` with `scopes` and registers the device key from it. */
  readonly pair: (
    host: TestHost,
    scopes?: ReadonlyArray<AuthEnvironmentScope>,
  ) => Effect.Effect<AuthSessionId, FleetError>;
}

let sessionCounter = 0;

export function makeTestOwner(): TestOwner {
  const { privateKey, publicKey } = NodeCrypto.generateKeyPairSync("ec", { namedCurve: "P-256" });
  const jwk = publicKey.export({ format: "jwk" }) as DpopPublicJwk;
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const sign = (payload: FleetApprovalPayload) => {
    const input = `${encode({ typ: FLEET_APPROVAL_TYP, alg: "ES256", jwk })}.${encode(payload)}`;
    const signature = NodeCrypto.sign("sha256", Buffer.from(input), {
      key: privateKey,
      dsaEncoding: "ieee-p1363",
    }).toString("base64url");
    return `${input}.${signature}`;
  };
  const pair = (
    host: TestHost,
    scopes: ReadonlyArray<AuthEnvironmentScope> = AuthAdministrativeClientScopes,
  ) =>
    Effect.gen(function* () {
      sessionCounter += 1;
      const sessionId = AuthSessionId.make(`session-${host.name}-${sessionCounter}`);
      host.sessions.set(sessionId, scopes);
      const keys = yield* onHost(host, FleetApprovalKeys.FleetApprovalKeys);
      yield* keys.register({ jwk }, sessionId);
      return sessionId;
    });
  return { jwk, sign, pair };
}

export function approvalPayload(input: {
  readonly id: string;
  readonly kind: string;
  readonly targets: ReadonlyArray<TestHost>;
  readonly body: FleetApprovalPayload["body"];
  readonly iat: number;
  readonly lifetimeSeconds?: number | null;
}): FleetApprovalPayload {
  return {
    v: 1,
    id: input.id,
    kind: input.kind,
    targets: input.targets.map((host) => host.environmentId),
    iat: input.iat,
    ...(input.lifetimeSeconds === null ? {} : { exp: input.iat + (input.lifetimeSeconds ?? 600) }),
    body: input.body,
  };
}
