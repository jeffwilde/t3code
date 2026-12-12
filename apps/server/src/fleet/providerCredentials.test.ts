import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  EnvironmentId,
  ProviderInstanceId,
  ProviderSetupError,
  type FleetOperation,
  type ProviderAuthState,
  type ServerProvider,
} from "@t3tools/contracts";
import * as ProviderHost from "@t3tools/provider-core/server/ProviderHost";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import {
  GROK_BROKERED_METHOD_ID,
  GROK_DEVICE_METHOD_ID,
  GrokBrokerClient,
  GrokCustodian,
  layerGrokCustodian,
  type GrokBrokerReason,
} from "@t3tools/provider-grok/server";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";

import {
  CLAUDE_OAUTH_TOKEN_ENV,
  CLAUDE_SETUP_TOKEN_METHOD_ID,
} from "../provider/ClaudeSetupToken.ts";
import { ANTIGRAVITY_GOOGLE_METHOD_ID } from "../provider/AntigravityAuth.ts";
import * as CodexBroker from "../provider/CodexChatGptBroker.ts";
import * as ProviderAuthService from "../provider/ProviderAuthService.ts";
import * as ServerSettings from "../serverSettings.ts";
import {
  approvalPayload,
  identityOf,
  makeTestHost,
  makeTestOwner,
  onHost,
  type TestHost,
  type TestHostOptions,
  type TestOwner,
} from "./fleet.testkit.ts";
import type { FleetApprovalPayload } from "./fleetApproval.ts";
import { CursorKeyRenewals } from "@t3tools/provider-cursor/server";

import { credentialFingerprint } from "./fleetCrypto.ts";
import * as FleetCredentials from "./FleetCredentials.ts";
import * as FleetOperations from "./FleetOperations.ts";
import { InProcessFleetNetwork } from "./FleetTransport.ts";
import * as ProviderCredentials from "./providerCredentials.ts";

const CLAUDE = ProviderInstanceId.make("claudeAgent");
const CODEX = ProviderInstanceId.make("codex");
const SETUP_TOKEN = "sk-ant-oat01-glue-test-token";
const TOKENS: CodexBroker.CodexBrokeredTokens = {
  accessToken: "codex-access-token",
  chatgptAccountId: "account-1",
  chatgptPlanType: "pro",
};

const nowSeconds = Clock.currentTimeMillis.pipe(Effect.map((ms) => Math.floor(ms / 1_000)));

const settledOn = (host: TestHost, operationId: string) =>
  onHost(
    host,
    Effect.gen(function* () {
      const operations = yield* FleetOperations.FleetOperations;
      const last = yield* operations.subscribe(operationId).pipe(
        Stream.takeUntil((operation) =>
          Object.values(operation.hosts).every(
            (row) => row.phase !== "pending" && row.phase !== "running",
          ),
        ),
        Stream.runLast,
      );
      return Option.getOrThrow(last);
    }),
  );

const signAndRun = (
  owner: TestOwner,
  coordinator: TestHost,
  input: { readonly id: string; readonly kind: string; readonly targets: ReadonlyArray<TestHost> },
  body: FleetApprovalPayload["body"],
) =>
  Effect.gen(function* () {
    const approval = owner.sign(
      approvalPayload({ ...input, body, iat: yield* nowSeconds, lifetimeSeconds: null }),
    );
    const started = yield* onHost(
      coordinator,
      Effect.flatMap(FleetOperations.FleetOperations, (operations) =>
        operations.start({ request: { kind: input.kind } as never, proof: { approval } }),
      ),
    );
    return yield* settledOn(coordinator, started.id);
  });

const phases = (operation: FleetOperation, hosts: ReadonlyArray<TestHost>) =>
  hosts.map((host) => operation.hosts[host.environmentId]?.phase);

const twoHosts = (options: { alpha?: Partial<TestHostOptions>; beta?: Partial<TestHostOptions> }) =>
  Effect.gen(function* () {
    const network = new InProcessFleetNetwork();
    const alpha = yield* makeTestHost(network, {
      name: "alpha",
      transport: "http",
      ...options.alpha,
    });
    const beta = yield* makeTestHost(network, { name: "beta", transport: "http", ...options.beta });
    const all = [alpha, beta];
    const owner = makeTestOwner();
    for (const host of all) yield* owner.pair(host);
    yield* signAndRun(
      owner,
      alpha,
      { id: "op-form", kind: "host.add", targets: all },
      { hosts: all.map(identityOf), newHost: { members: all.map(identityOf), grants: [] } },
    );
    return { owner, alpha, beta, all };
  });

/** The provider stores' seam over a host's settings, with the sign-in service recording installs. */
const methodsRecording = (
  installs: Array<{ instanceId: string; methodId: string; secret: string }>,
  // What the agent reports when it is checked again after the install (verify after apply).
  afterInstall: {
    readonly status: "authenticated" | "unauthenticated";
    readonly message?: string;
  } = {
    status: "authenticated",
  },
) =>
  ProviderCredentials.layerMethods.pipe(
    Layer.provide(
      Layer.mergeAll(
        Layer.mock(ProviderRegistry.ProviderRegistry)({
          refreshInstance: (instanceId) =>
            Effect.succeed([
              {
                instanceId,
                auth: { status: afterInstall.status },
                ...(afterInstall.message ? { message: afterInstall.message } : {}),
              } as unknown as ServerProvider,
            ]),
        }),
        Layer.mock(ProviderAuthService.ProviderAuthService)({
          installStaticCredential: (input) =>
            Effect.sync(() => {
              installs.push({
                instanceId: input.instanceId,
                methodId: input.methodId,
                secret: Redacted.value(input.secret),
              });
              return {} as ProviderAuthState;
            }),
        }),
        // The Claude path reads settings; the host's provider stores are not reached here.
        Layer.mock(ProviderHost.ProviderHost)({
          paths: {} as never,
          settings: {} as never,
          resolveAttachmentPath: () => null,
        }),
        NodeServices.layer,
      ),
    ),
  );

const ANTIGRAVITY = ProviderInstanceId.make("antigravity");
const GOOGLE_SIGN_IN = JSON.stringify({ v: 1, file: "dG9rZW4tZmlsZQ==" });

/** Antigravity's sign-in service: the holder gives its token file, a taker may refuse the copy. */
const antigravityMethods = (
  installs: Array<{ instanceId: string; methodId: string; secret: string }>,
  holds: boolean,
  rejection?: string,
) =>
  ProviderCredentials.layerMethods.pipe(
    Layer.provide(
      Layer.mergeAll(
        Layer.mock(ProviderRegistry.ProviderRegistry)({
          refreshInstance: (instanceId) =>
            Effect.succeed([
              { instanceId, auth: { status: "authenticated" } } as unknown as ServerProvider,
            ]),
        }),
        Layer.mock(ProviderAuthService.ProviderAuthService)({
          readSharedCredential: () =>
            Effect.succeed(holds ? Option.some(Redacted.make(GOOGLE_SIGN_IN)) : Option.none()),
          installStaticCredential: (input) =>
            rejection !== undefined
              ? Effect.fail(
                  new ProviderSetupError({
                    instanceId: input.instanceId,
                    operation: "installStaticCredential",
                    detail: rejection,
                  }),
                )
              : Effect.sync(() => {
                  installs.push({
                    instanceId: input.instanceId,
                    methodId: input.methodId,
                    secret: Redacted.value(input.secret),
                  });
                  return {} as ProviderAuthState;
                }),
        }),
        Layer.mock(ProviderHost.ProviderHost)({
          paths: {} as never,
          settings: {} as never,
          resolveAttachmentPath: () => null,
        }),
        NodeServices.layer,
      ),
    ),
  );

const shareAntigravity = (rejection?: string) =>
  Effect.gen(function* () {
    const installs: Array<{ instanceId: string; methodId: string; secret: string }> = [];
    const { owner, alpha, beta, all } = yield* twoHosts({
      alpha: { providerLayer: antigravityMethods([], true) },
      beta: { providerLayer: antigravityMethods(installs, false, rejection) },
    });
    yield* onHost(
      alpha,
      Effect.flatMap(ServerSettings.ServerSettingsService, (settings) =>
        settings.updateProviderInstance({
          operation: "upsert",
          instanceId: ANTIGRAVITY,
          instance: { driver: "antigravity" as never },
        }),
      ),
    );
    yield* onHost(
      beta,
      Effect.flatMap(ServerSettings.ServerSettingsService, (settings) =>
        settings.updateProviderInstance({
          operation: "upsert",
          instanceId: ANTIGRAVITY,
          instance: { driver: "antigravity" as never },
        }),
      ),
    );
    const operation = yield* signAndRun(
      owner,
      alpha,
      { id: "op-antigravity", kind: "credential.propagate", targets: all },
      {
        credentialId: "antigravity-subscription",
        instanceId: ANTIGRAVITY,
        methodId: ANTIGRAVITY_GOOGLE_METHOD_ID,
        mode: "fleet-replicable",
        fingerprint: credentialFingerprint(ANTIGRAVITY_GOOGLE_METHOD_ID, GOOGLE_SIGN_IN),
      },
    );
    return { operation, installs, alpha, beta };
  });

it.effect("one Google sign-in for Antigravity is installed on a second host through agy", () =>
  Effect.gen(function* () {
    const { operation, installs, alpha, beta } = yield* shareAntigravity();
    assert.deepStrictEqual(phases(operation, [alpha, beta]), ["succeeded", "succeeded"]);
    assert.deepStrictEqual(installs, [
      { instanceId: ANTIGRAVITY, methodId: ANTIGRAVITY_GOOGLE_METHOD_ID, secret: GOOGLE_SIGN_IN },
    ]);
  }).pipe(Effect.scoped),
);

it.effect("says plainly when Google rejects a second host's copy of the Antigravity sign-in", () =>
  Effect.gen(function* () {
    const reason =
      "Google did not accept the copy of the shared Antigravity sign-in on this host, so it was removed.";
    const { operation, installs, alpha, beta } = yield* shareAntigravity(reason);
    assert.deepStrictEqual(phases(operation, [alpha, beta]), ["succeeded", "failed"]);
    assert.deepStrictEqual(installs, []);
    assert.include(JSON.stringify(operation.hosts[beta.environmentId]), "Google did not accept");
  }).pipe(Effect.scoped),
);

it("routes each shared method to its provider's store by driver, never by method id alone", () => {
  const grant = (
    methodId: string,
    mode: FleetCredentials.CredentialGrant["mode"] = "fleet-replicable",
  ) =>
    ({ credentialId: "c", instanceId: CLAUDE, methodId, mode }) as FleetCredentials.CredentialGrant;
  assert.strictEqual(
    ProviderCredentials.providerMethodOf("claudeAgent", grant("claude-setup-token")),
    "claude",
  );
  assert.strictEqual(ProviderCredentials.providerMethodOf("cursor", grant("browser")), "cursor");
  assert.strictEqual(
    ProviderCredentials.providerMethodOf("claudeAgent", grant("browser")),
    undefined,
  );
  assert.strictEqual(
    ProviderCredentials.providerMethodOf("mistral", grant("studio-api-key")),
    "mistral-studio",
  );
  assert.strictEqual(
    ProviderCredentials.providerMethodOf("mistral", grant("browser-auth-delegated")),
    "mistral-vibe",
  );
  assert.strictEqual(
    ProviderCredentials.providerMethodOf("codex", grant("chatgpt-device-code", "fleet-brokered")),
    "codex-brokered",
  );
  assert.strictEqual(
    ProviderCredentials.providerMethodOf("codex", grant("env:OPENAI_API_KEY")),
    undefined,
  );
  // Grok Build's xAI sign-in is only ever lent, never copied.
  assert.strictEqual(
    ProviderCredentials.providerMethodOf("grok", grant(GROK_DEVICE_METHOD_ID, "fleet-brokered")),
    "grok-brokered",
  );
  assert.strictEqual(
    ProviderCredentials.providerMethodOf("grok", grant(GROK_DEVICE_METHOD_ID)),
    undefined,
  );
  assert.strictEqual(
    ProviderCredentials.providerMethodOf("antigravity", grant(ANTIGRAVITY_GOOGLE_METHOD_ID)),
    "antigravity",
  );
  assert.strictEqual(
    ProviderCredentials.providerMethodOf("codex", grant("oauth-personal")),
    undefined,
  );
  assert.deepStrictEqual(ProviderCredentials.sharedSignInMethodOf("antigravity"), {
    methodId: ANTIGRAVITY_GOOGLE_METHOD_ID,
    mode: "fleet-replicable",
  });
  assert.deepStrictEqual(ProviderCredentials.sharedSignInMethodOf("grok"), {
    methodId: GROK_DEVICE_METHOD_ID,
    mode: "fleet-brokered",
  });
});

it.effect(
  "a Claude setup token saved on one host is installed through the sign-in service elsewhere",
  () =>
    Effect.gen(function* () {
      const alphaInstalls: Array<{ instanceId: string; methodId: string; secret: string }> = [];
      const betaInstalls: Array<{ instanceId: string; methodId: string; secret: string }> = [];
      const { owner, alpha, beta, all } = yield* twoHosts({
        alpha: { providerLayer: methodsRecording(alphaInstalls) },
        beta: { providerLayer: methodsRecording(betaInstalls) },
      });
      yield* onHost(
        alpha,
        Effect.flatMap(ServerSettings.ServerSettingsService, (settings) =>
          settings.updateProviderInstance({
            operation: "upsert",
            instanceId: CLAUDE,
            instance: {
              driver: "claudeAgent" as never,
              environment: [{ name: CLAUDE_OAUTH_TOKEN_ENV, value: SETUP_TOKEN, sensitive: true }],
            },
          }),
        ),
      );
      const operation = yield* signAndRun(
        owner,
        alpha,
        { id: "op-claude", kind: "credential.propagate", targets: all },
        {
          credentialId: "claude-subscription",
          instanceId: CLAUDE,
          methodId: CLAUDE_SETUP_TOKEN_METHOD_ID,
          mode: "fleet-replicable",
          fingerprint: credentialFingerprint(CLAUDE_SETUP_TOKEN_METHOD_ID, SETUP_TOKEN),
        },
      );
      assert.deepStrictEqual(phases(operation, [alpha, beta]), ["succeeded", "succeeded"]);
      assert.deepStrictEqual(alphaInstalls, []);
      assert.deepStrictEqual(betaInstalls, [
        { instanceId: CLAUDE, methodId: CLAUDE_SETUP_TOKEN_METHOD_ID, secret: SETUP_TOKEN },
      ]);
    }).pipe(Effect.scoped),
);

it.effect("a share is not done on a host whose agent still is not signed in after it", () =>
  Effect.gen(function* () {
    // rc11: p1 took the Codex binding and recorded "succeeded", yet its Codex was signed out.
    const custodianContext = yield* Layer.build(CodexBroker.layerCustodian);
    const custodian = Context.get(custodianContext, CodexBroker.CodexChatGptCustodian);
    yield* custodian.register(CODEX, () => Effect.succeed(TOKENS));
    const betaInstalls: Array<{ instanceId: string; methodId: string; secret: string }> = [];
    const { owner, alpha, all } = yield* twoHosts({
      alpha: {
        providerLayer: ProviderCredentials.layerCustodian.pipe(
          Layer.provide(Layer.merge(Layer.succeedContext(custodianContext), layerGrokCustodian)),
        ),
      },
      beta: {
        providerLayer: methodsRecording(betaInstalls, {
          status: "unauthenticated",
          message: "Codex CLI is not authenticated.",
        }),
      },
    });
    const granted = yield* signAndRun(
      owner,
      alpha,
      { id: "op-codex-unverified", kind: "credential.propagate", targets: all },
      {
        credentialId: "codex-chatgpt",
        instanceId: CODEX,
        methodId: "chatgpt-device-code",
        mode: "fleet-brokered",
        custodian: alpha.environmentId,
        chatgptAccountId: "account-1",
      },
    );
    assert.deepStrictEqual(phases(granted, all), ["succeeded", "needs-user"]);
    assert.include(
      Object.values(granted.hosts)[1]?.detail ?? "",
      "the agent here is not signed in: Codex CLI is not authenticated.",
    );
  }).pipe(Effect.scoped),
);

it.effect("the Codex driver's broker client reaches the custodian's own login over the fleet", () =>
  Effect.gen(function* () {
    // W4's custodian, with one instance whose login issues tokens and remembers why it was asked.
    const custodianContext = yield* Layer.build(CodexBroker.layerCustodian);
    const custodian = Context.get(custodianContext, CodexBroker.CodexChatGptCustodian);
    const reasons: Array<CodexBroker.CodexBrokerReason> = [];
    yield* custodian.register(CODEX, (reason) => Effect.sync(() => (reasons.push(reason), TOKENS)));
    const betaInstalls: Array<{ instanceId: string; methodId: string; secret: string }> = [];
    const { owner, alpha, beta, all } = yield* twoHosts({
      alpha: {
        providerLayer: ProviderCredentials.layerCustodian.pipe(
          Layer.provide(Layer.merge(Layer.succeedContext(custodianContext), layerGrokCustodian)),
        ),
      },
      beta: { providerLayer: methodsRecording(betaInstalls) },
    });
    const granted = yield* signAndRun(
      owner,
      alpha,
      { id: "op-codex", kind: "credential.propagate", targets: all },
      {
        credentialId: "codex-chatgpt",
        instanceId: CODEX,
        methodId: "chatgpt-device-code",
        mode: "fleet-brokered",
        custodian: alpha.environmentId,
        chatgptAccountId: "account-1",
      },
    );
    assert.deepStrictEqual(phases(granted, all), ["succeeded", "succeeded"]);
    // The member's Codex instance was bound to the custodian through the sign-in service.
    assert.deepStrictEqual(
      betaInstalls.map((entry) => [entry.methodId, JSON.parse(entry.secret)]),
      [
        [
          CodexBroker.CODEX_BROKERED_METHOD_ID,
          { custodian: alpha.environmentId, credentialId: "codex-chatgpt" },
        ],
      ],
    );

    // Beta's driver asks through the relay its fleet core filled.
    const clientContext = yield* Layer.build(ProviderCredentials.layerBrokerClient);
    yield* Ref.set(
      Context.get(clientContext, ProviderCredentials.FleetCredentialsRelay),
      Option.some(Context.get(beta.context, FleetCredentials.FleetCredentials)),
    );
    const client = Context.get(clientContext, CodexBroker.CodexChatGptBrokerClient);
    const request = {
      custodian: alpha.environmentId,
      credentialId: "codex-chatgpt",
      instanceId: CODEX,
      reason: "unauthorized" as const,
    };
    assert.deepStrictEqual(yield* client.fetch(request), TOKENS);
    assert.deepStrictEqual(reasons, ["unauthorized"]);
    // A binding naming any other custodian is not asked at all.
    const other = yield* Effect.flip(
      client.fetch({ ...request, custodian: EnvironmentId.make("host-elsewhere") }),
    );
    assert.strictEqual(other._tag, "ProviderSetupError");
    assert.deepStrictEqual(reasons, ["unauthorized"]);

    yield* signAndRun(
      owner,
      alpha,
      { id: "op-remove-beta", kind: "host.remove", targets: all },
      { environmentId: beta.environmentId },
    );
    yield* Effect.flip(client.fetch(request));
    // The custodian itself stopped serving the removed host too.
    const direct = yield* Effect.flip(
      custodian.issue({ instanceId: CODEX, requester: beta.environmentId, reason: "initial" }),
    );
    assert.strictEqual(direct._tag, "ProviderSetupError");
  }).pipe(Effect.scoped),
);

it.effect("seams filled after the fleet core starts are used from then on", () =>
  Effect.gen(function* () {
    const betaInstalls: Array<{ instanceId: string; methodId: string; secret: string }> = [];
    const alphaInstalls: Array<{ instanceId: string; methodId: string; secret: string }> = [];
    const { owner, alpha, beta, all } = yield* twoHosts({
      alpha: { providerLayer: methodsRecording(alphaInstalls) },
      beta: { providerLayer: FleetCredentials.layerSeams },
    });
    // As the server does once the provider services exist above the fleet core.
    const methods = yield* Layer.build(methodsRecording(betaInstalls)).pipe(
      Effect.provide(beta.context),
    );
    // The test host's type leaves out its optional provider layer; the slot is in its context.
    const seams = beta.context as unknown as Context.Context<FleetCredentials.FleetCredentialSeams>;
    yield* Ref.set(Context.get(seams, FleetCredentials.FleetCredentialSeams), {
      methods: Context.get(methods, FleetCredentials.FleetCredentialMethods),
    });
    yield* onHost(
      alpha,
      Effect.flatMap(ServerSettings.ServerSettingsService, (settings) =>
        settings.updateProviderInstance({
          operation: "upsert",
          instanceId: CLAUDE,
          instance: {
            driver: "claudeAgent" as never,
            environment: [{ name: CLAUDE_OAUTH_TOKEN_ENV, value: SETUP_TOKEN, sensitive: true }],
          },
        }),
      ),
    );
    const operation = yield* signAndRun(
      owner,
      alpha,
      { id: "op-claude-late", kind: "credential.propagate", targets: all },
      {
        credentialId: "claude-subscription",
        instanceId: CLAUDE,
        methodId: CLAUDE_SETUP_TOKEN_METHOD_ID,
        mode: "fleet-replicable",
        fingerprint: credentialFingerprint(CLAUDE_SETUP_TOKEN_METHOD_ID, SETUP_TOKEN),
      },
    );
    assert.deepStrictEqual(phases(operation, all), ["succeeded", "succeeded"]);
    assert.deepStrictEqual(
      betaInstalls.map((entry) => entry.secret),
      [SETUP_TOKEN],
    );
  }).pipe(Effect.scoped),
);

it.effect("W5's Grok renewal hook tells the fleet core which approved key was replaced", () =>
  Effect.gen(function* () {
    const told = yield* Deferred.make<{
      readonly instanceId: string;
      readonly methodId: string;
      readonly predecessorFingerprint: string;
    }>();
    const context = yield* Layer.build(ProviderCredentials.layerBelowProviders);
    const hook = Context.get(context, CursorKeyRenewals);
    // Before the fleet core has started, a renewal stays local.
    yield* hook.renewed({
      instanceId: ProviderInstanceId.make("cursor"),
      methodId: "browser",
      predecessor: Redacted.make('{"apiKey":"grok-0"}'),
    });
    const renewed: FleetCredentials.FleetCredentials["Service"]["renewed"] = (input) =>
      Deferred.succeed(told, input).pipe(Effect.asVoid);
    yield* Ref.set(
      Context.get(context, ProviderCredentials.FleetCredentialsRelay),
      // Only `renewed` is reached by the hook.
      Option.some({ renewed } as unknown as FleetCredentials.FleetCredentials["Service"]),
    );
    yield* hook.renewed({
      instanceId: ProviderInstanceId.make("cursor"),
      methodId: "browser",
      predecessor: Redacted.make('{"apiKey":"grok-1"}'),
    });
    assert.deepStrictEqual(yield* Deferred.await(told), {
      instanceId: "cursor",
      methodId: "browser",
      predecessorFingerprint: credentialFingerprint("browser", '{"apiKey":"grok-1"}'),
    });
  }).pipe(Effect.scoped),
);

it.effect("a member's Grok Build borrows the custodian's xAI token over the fleet", () =>
  Effect.gen(function* () {
    const GROK = ProviderInstanceId.make("grok");
    const TOKEN = { accessToken: "xai-access-token", expiresAtMs: 4_102_444_800_000 };
    const grokContext = yield* Layer.build(layerGrokCustodian);
    const custodian = Context.get(grokContext, GrokCustodian);
    const reasons: Array<GrokBrokerReason> = [];
    yield* custodian.register(GROK, (reason) => Effect.sync(() => (reasons.push(reason), TOKEN)));
    const betaInstalls: Array<{ instanceId: string; methodId: string; secret: string }> = [];
    const { owner, alpha, beta, all } = yield* twoHosts({
      alpha: {
        providerLayer: ProviderCredentials.layerCustodian.pipe(
          Layer.provide(Layer.merge(CodexBroker.layerCustodian, Layer.succeedContext(grokContext))),
        ),
      },
      beta: { providerLayer: methodsRecording(betaInstalls) },
    });
    const granted = yield* signAndRun(
      owner,
      alpha,
      { id: "op-grok", kind: "credential.propagate", targets: all },
      {
        credentialId: "grok-xai",
        instanceId: GROK,
        methodId: GROK_DEVICE_METHOD_ID,
        mode: "fleet-brokered",
        custodian: alpha.environmentId,
      },
    );
    assert.deepStrictEqual(phases(granted, all), ["succeeded", "succeeded"]);
    // The member's Grok instance is bound to the custodian; no token was copied to it.
    assert.deepStrictEqual(
      betaInstalls.map((entry) => [entry.methodId, JSON.parse(entry.secret)]),
      [[GROK_BROKERED_METHOD_ID, { custodian: alpha.environmentId, credentialId: "grok-xai" }]],
    );

    const clientContext = yield* Layer.build(ProviderCredentials.layerGrokBrokerClient);
    yield* Ref.set(
      Context.get(clientContext, ProviderCredentials.FleetCredentialsRelay),
      Option.some(Context.get(beta.context, FleetCredentials.FleetCredentials)),
    );
    const client = Context.get(clientContext, GrokBrokerClient);
    const request = {
      custodian: alpha.environmentId,
      credentialId: "grok-xai",
      instanceId: GROK,
      reason: "initial" as const,
    };
    assert.deepStrictEqual(yield* client.fetch(request), TOKEN);
    assert.deepStrictEqual(yield* client.fetch({ ...request, reason: "unauthorized" }), TOKEN);
    assert.deepStrictEqual(reasons, ["initial", "unauthorized"]);
    const other = yield* Effect.flip(
      client.fetch({ ...request, custodian: EnvironmentId.make("host-elsewhere") }),
    );
    assert.strictEqual(other._tag, "ProviderSetupError");

    yield* signAndRun(
      owner,
      alpha,
      { id: "op-remove-beta", kind: "host.remove", targets: all },
      { environmentId: beta.environmentId },
    );
    yield* Effect.flip(client.fetch(request));
    const direct = yield* Effect.flip(
      custodian.issue({ instanceId: GROK, requester: beta.environmentId, reason: "initial" }),
    );
    assert.strictEqual(direct._tag, "ProviderSetupError");
    assert.deepStrictEqual(reasons, ["initial", "unauthorized"]);
  }).pipe(Effect.scoped),
);
