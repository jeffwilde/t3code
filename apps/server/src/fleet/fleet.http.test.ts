import { assert, it } from "@effect/vitest";
import { ProviderInstanceId, type FleetOperation } from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";

import * as ServerSettings from "../serverSettings.ts";
import {
  approvalPayload,
  identityOf,
  makeTestHost,
  makeTestOwner,
  onHost,
  serveFleetApi,
  type TestHost,
  type TestOwner,
} from "./fleet.testkit.ts";
import type { FleetApprovalPayload } from "./fleetApproval.ts";
import { credentialFingerprint, signFleetRequest } from "./fleetCrypto.ts";
import * as FleetHostKeys from "./FleetHostKeys.ts";
import * as FleetOperations from "./FleetOperations.ts";
import { InProcessFleetNetwork } from "./FleetTransport.ts";
import { FLEET_BUDGETS, FLEET_PROOF_HEADER } from "./http.ts";

const INSTANCE = ProviderInstanceId.make("claudeAgent");
const VARIABLE = "ANTHROPIC_API_KEY";
const METHOD = `env:${VARIABLE}`;
const KEY = "sk-fleet-http-key-0001";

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

/** Three hosts that reach each other only through their fleet API handlers. */
const httpFleet = Effect.gen(function* () {
  const network = new InProcessFleetNetwork();
  const hosts: Array<TestHost> = [];
  for (const name of ["alpha", "beta", "gamma"]) {
    hosts.push(yield* makeTestHost(network, { name, transport: "http" }));
  }
  const owner = makeTestOwner();
  for (const host of hosts) yield* owner.pair(host);
  const formed = yield* signAndRun(
    owner,
    hosts[0]!,
    { id: "op-form", kind: "host.add", targets: hosts },
    { hosts: hosts.map(identityOf), newHost: { members: hosts.map(identityOf), grants: [] } },
  );
  const [alpha, beta, gamma] = hosts as [TestHost, TestHost, TestHost];
  return { network, owner, formed, alpha, beta, gamma, all: hosts };
});

it.effect("hosts that pin nothing form a fleet and share a key over the fleet API", () =>
  Effect.gen(function* () {
    const { owner, formed, alpha, all } = yield* httpFleet;
    assert.deepStrictEqual(phases(formed, all), ["succeeded", "succeeded", "succeeded"]);
    yield* onHost(
      alpha,
      Effect.flatMap(ServerSettings.ServerSettingsService, (settings) =>
        settings.updateProviderInstance({
          operation: "upsert",
          instanceId: INSTANCE,
          instance: {
            driver: "claudeAgent" as never,
            environment: [{ name: VARIABLE, value: KEY, sensitive: true }],
          },
        }),
      ),
    );
    const shared = yield* signAndRun(
      owner,
      alpha,
      { id: "op-key", kind: "credential.propagate", targets: all },
      {
        credentialId: "claude-console",
        instanceId: INSTANCE,
        methodId: METHOD,
        mode: "fleet-replicable",
        fingerprint: credentialFingerprint(METHOD, KEY),
      },
    );
    assert.deepStrictEqual(phases(shared, all), ["succeeded", "succeeded", "succeeded"]);
    for (const host of all) {
      const settings = yield* onHost(
        host,
        Effect.flatMap(ServerSettings.ServerSettingsService, (service) => service.getSettings),
      );
      assert.strictEqual(
        settings.providerInstances[INSTANCE]?.environment?.find((entry) => entry.name === VARIABLE)
          ?.value,
        KEY,
      );
    }
  }).pipe(Effect.scoped),
);

it.effect("the fleet API takes only host-signed requests, on separate budgets", () =>
  Effect.gen(function* () {
    const { network, alpha, beta } = yield* httpFleet;
    const handler = yield* serveFleetApi(network, beta);
    const alphaKeys = Context.get(alpha.context, FleetHostKeys.FleetHostKeys).keys;
    const htu = "https://beta.fleet.test/api/fleet/host-record";
    const body = "{}";
    const signed = (
      overrides: { readonly body?: string; readonly key?: typeof alphaKeys.signing } = {},
    ) =>
      Effect.map(nowSeconds, (now) =>
        signFleetRequest({
          key: overrides.key ?? alphaKeys.signing,
          iss: alpha.environmentId,
          aud: beta.environmentId,
          htm: "POST",
          htu,
          body: overrides.body ?? body,
          nowSeconds: now,
        }),
      );
    const post = (headers: Record<string, string>, sent = body) =>
      Effect.promise(() =>
        handler(
          new Request(htu, {
            method: "POST",
            headers: { "content-type": "application/json", host: "beta.fleet.test", ...headers },
            body: sent,
          }),
        ),
      ).pipe(Effect.map((response) => response.status));

    const proof = yield* signed();
    assert.strictEqual(yield* post({ [FLEET_PROOF_HEADER]: proof }), 200);
    // A browser, a session or a bearer never reaches the fleet API.
    for (const extra of [
      { origin: "https://beta.fleet.test" },
      { authorization: "Bearer session-token" },
      { cookie: "t3_session=abc" },
    ]) {
      assert.strictEqual(yield* post({ [FLEET_PROOF_HEADER]: proof, ...extra }), 403);
    }
    assert.strictEqual(yield* post({}), 401);
    assert.strictEqual(yield* post({ [FLEET_PROOF_HEADER]: proof }, '{"x":1}'), 401);
    for (let index = 0; index < FLEET_BUDGETS.unpinned; index += 1) yield* post({});
    assert.strictEqual(yield* post({}), 403);
    // Callers anyone can be cannot starve a pinned member.
    assert.strictEqual(yield* post({ [FLEET_PROOF_HEADER]: yield* signed() }), 200);
  }).pipe(Effect.scoped),
);
