import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import { ProviderInstanceId, ThreadId, type ModelSelection } from "@t3tools/contracts";
import * as NodeOS from "node:os";
import * as NodeURL from "node:url";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

import { BurnRouteResolver } from "@t3tools/provider-core/server/burnRoutes";

import { MistralSettings } from "../settings.ts";
import { makeMistralRuntime, mistralSpawnEnvironment, type MistralRouting } from "./adapter.ts";
import { VIBE_CLIENT_CAPABILITIES_META } from "./vibeAuthContract.ts";

const FIXTURE = NodeURL.fileURLToPath(
  new URL("./fixtures/vibe-acp-turn-fixture.mjs", import.meta.url),
);
const INSTANCE = ProviderInstanceId.make("mistral");
const settings = Schema.decodeSync(MistralSettings)({ enabled: true });
const STUDIO_KEY = "test-only-studio-key-0001";
const FIXTURE_PATH = process.env.PATH;

const routing = (studioKey: string | undefined, defaultRouteId?: string): MistralRouting => ({
  instanceId: INSTANCE,
  instanceEnvironment: [{ name: "EXTRA", value: "1", sensitive: false }],
  defaultRouteId,
  studioKey: Effect.succeed(studioKey),
});

const selection = (routeId?: string): ModelSelection =>
  ({
    instanceId: INSTANCE,
    model: "default",
    ...(routeId === undefined ? {} : { routeId }),
  }) as ModelSelection;

/** A fixture resolver Layer, standing in for W6's. */
const fixtureResolver = (seen: string[]) =>
  Layer.succeed(BurnRouteResolver, {
    resolveRoute: (request) =>
      Effect.sync(() => {
        seen.push(`${request.routeId}:${request.threadId ?? "-"}:${request.environment.length}`);
        return {
          envOverlay: { ROUTE_MARK: request.routeId ?? "none" },
          strip: ["STRIP_ME"],
        };
      }),
  });

/** A fixture with W6's storage convention: route keys arrive as `T3CODE_ROUTE_<ROUTE>__<NAME>`. */
const conventionResolver = Layer.succeed(BurnRouteResolver, {
  resolveRoute: (request) =>
    Effect.sync(() => {
      const stored = request.environment.find(
        (variable) => variable.name === "T3CODE_ROUTE_API__MISTRAL_API_KEY",
      );
      return request.routeId === "api" && stored
        ? { envOverlay: { MISTRAL_API_KEY: stored.value }, strip: [stored.name] }
        : { envOverlay: {}, strip: [...(stored ? [stored.name] : []), "MISTRAL_API_KEY"] };
    }),
});

describe("Mistral spawn route", () => {
  it.effect("hands an in-app key to the resolver under the route variable, never to Vibe", () =>
    Effect.gen(function* () {
      const environment = {
        PATH: "/bin",
        T3CODE_ROUTE_API__MISTRAL_API_KEY: "test-only-route-key-0001",
      };
      const api = yield* mistralSpawnEnvironment(settings, routing(STUDIO_KEY), {
        environment,
        modelSelection: selection("api"),
      }).pipe(Effect.provide(conventionResolver));
      assert.equal(api.MISTRAL_API_KEY, STUDIO_KEY);
      const vibe = yield* mistralSpawnEnvironment(settings, routing(STUDIO_KEY), {
        environment,
        modelSelection: selection("vibe"),
      }).pipe(Effect.provide(conventionResolver));
      assert.isFalse(Object.hasOwn(vibe, "MISTRAL_API_KEY"));
      for (const result of [api, vibe])
        assert.isFalse(Object.keys(result).some((name) => name.startsWith("T3CODE_ROUTE_")));
    }),
  );

  it.effect("gives the API route the Studio key and the Vibe route none", () =>
    Effect.gen(function* () {
      const environment = { MISTRAL_API_KEY: "test-only-ambient", PATH: "/bin" };
      const api = yield* mistralSpawnEnvironment(settings, routing(STUDIO_KEY), {
        environment,
        modelSelection: selection("api"),
      });
      assert.equal(api.MISTRAL_API_KEY, STUDIO_KEY);
      const vibe = yield* mistralSpawnEnvironment(settings, routing(STUDIO_KEY), {
        environment,
        modelSelection: selection("vibe"),
      });
      assert.isFalse(Object.hasOwn(vibe, "MISTRAL_API_KEY"));
      const unset = yield* mistralSpawnEnvironment(settings, routing(STUDIO_KEY), { environment });
      assert.isFalse(Object.hasOwn(unset, "MISTRAL_API_KEY"));
      const defaulted = yield* mistralSpawnEnvironment(settings, routing(STUDIO_KEY, "api"), {
        environment,
      });
      assert.equal(defaulted.MISTRAL_API_KEY, STUDIO_KEY);
    }),
  );

  it.effect("refuses the API route without a Studio key, without naming a variable", () =>
    Effect.gen(function* () {
      const result = yield* Effect.exit(
        mistralSpawnEnvironment(settings, routing(undefined), {
          environment: {},
          modelSelection: selection("api"),
        }),
      );
      assert.isTrue(Exit.isFailure(result));
      assert.notInclude(String(result), "MISTRAL_API_KEY");
    }),
  );

  it.effect("applies the resolver's overlay, then its strip", () =>
    Effect.gen(function* () {
      const seen: string[] = [];
      const threadId = ThreadId.make("thread-1");
      const environment = yield* mistralSpawnEnvironment(settings, routing(STUDIO_KEY), {
        environment: { STRIP_ME: "x" },
        modelSelection: selection("api"),
        threadId,
      }).pipe(Effect.provide(fixtureResolver(seen)));
      // The instance variable plus the in-app key under its route name.
      assert.deepEqual(seen, ["api:thread-1:2"]);
      assert.equal(environment.ROUTE_MARK, "api");
      assert.isFalse(Object.hasOwn(environment, "STRIP_ME"));
      assert.equal(environment.MISTRAL_API_KEY, STUDIO_KEY);
    }),
  );

  it.live("spawns Vibe with the key on an API thread and without it on a plan thread", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const directory = yield* fileSystem.makeTempDirectoryScoped();
      const run = (routeId: string) =>
        Effect.gen(function* () {
          const report = `${directory}/${routeId}.json`;
          const makeRuntime = makeMistralRuntime(
            { ...settings, binaryPath: FIXTURE },
            {
              PATH: FIXTURE_PATH,
              HOME: NodeOS.tmpdir(),
              VIBE_FIXTURE_MODE: "turn",
              VIBE_FIXTURE_REPORT: report,
            },
            routing(STUDIO_KEY),
          );
          const runtime = yield* makeRuntime({
            cwd: NodeOS.tmpdir(),
            runtimePolicy: { cwd: NodeOS.tmpdir() } as never,
            mcpServers: [],
            clientCapabilities: {
              fs: { readTextFile: false, writeTextFile: false },
              terminal: false,
              _meta: VIBE_CLIENT_CAPABILITIES_META,
            },
            clientInfo: { name: "t3-code", version: "0.0.0" },
            modelSelection: selection(routeId),
          } as unknown as Parameters<typeof makeRuntime>[0]);
          yield* runtime.start();
          const text = yield* fileSystem.readFileString(report);
          return (JSON.parse(text) as { apiKeyPresent: boolean }).apiKeyPresent;
        }).pipe(Effect.scoped);
      assert.isTrue(yield* run("api"));
      assert.isFalse(yield* run("vibe"));
    }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
  );
});
