import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { ModelSelection } from "./modelSelection.ts";
import { ProviderInstanceId } from "./providerInstance.ts";

const decodeModelSelection = Schema.decodeUnknownEffect(ModelSelection);
const encodeModelSelection = Schema.encodeUnknownEffect(ModelSelection);

it.effect("ModelSelection migrates legacy `provider` field to `instanceId`", () =>
  Effect.gen(function* () {
    const parsed = yield* decodeModelSelection({
      provider: "codex",
      model: "gpt-5-codex",
      options: [{ id: "reasoningEffort", value: "high" }],
    });
    assert.strictEqual(parsed.instanceId, ProviderInstanceId.make("codex"));
    assert.strictEqual(parsed.model, "gpt-5-codex");
    assert.deepStrictEqual(parsed.options, [{ id: "reasoningEffort", value: "high" }]);
  }),
);

it.effect("ModelSelection prefers explicit instanceId over legacy provider", () =>
  Effect.gen(function* () {
    const parsed = yield* decodeModelSelection({
      provider: "codex",
      instanceId: "codex_personal",
      model: "gpt-5-codex",
    });
    assert.strictEqual(parsed.instanceId, ProviderInstanceId.make("codex_personal"));
  }),
);

it.effect("ModelSelection treats null options as omitted", () =>
  Effect.gen(function* () {
    const parsed = yield* decodeModelSelection({
      instanceId: "codex",
      model: "gpt-5",
      options: null,
    });
    assert.deepStrictEqual(parsed, {
      instanceId: ProviderInstanceId.make("codex"),
      model: "gpt-5",
    });
  }),
);

it.effect(
  "ModelSelection decodes unknown driver kinds via legacy provider (rollback / fork invariant)",
  () =>
    Effect.gen(function* () {
      const parsed = yield* decodeModelSelection({
        provider: "ollama",
        model: "llama3:70b",
        options: [{ id: "temperature", value: "0.4" }],
      });
      assert.strictEqual(parsed.instanceId, ProviderInstanceId.make("ollama"));
      assert.strictEqual(parsed.model, "llama3:70b");
    }),
);

it.effect(
  "normalizes legacy object-shaped options on decode and re-encodes as a canonical array",
  () =>
    Effect.gen(function* () {
      const decoded = yield* decodeModelSelection({
        provider: "claudeAgent",
        model: "claude-opus-4-6",
        options: {
          effort: "max",
          fastMode: true,

          emptyStr: "   ",
          nullish: null,
          nested: { foo: 1 },
        },
      });
      assert.deepStrictEqual(decoded.options, [
        { id: "effort", value: "max" },
        { id: "fastMode", value: true },
      ]);
      const encoded = yield* encodeModelSelection(decoded);
      assert.deepStrictEqual(encoded.options, decoded.options);
    }),
);

it.effect("ModelSelection round-trips a burn route", () =>
  Effect.gen(function* () {
    const parsed = yield* decodeModelSelection({
      instanceId: "codex",
      model: "gpt-5",
      routeId: "included-api",
    });
    assert.strictEqual(parsed.routeId, "included-api");
    assert.deepStrictEqual(yield* encodeModelSelection(parsed), {
      instanceId: "codex",
      model: "gpt-5",
      routeId: "included-api",
    });
  }),
);

it.effect("ModelSelection without a route keeps the old shape", () =>
  Effect.gen(function* () {
    const old = {
      instanceId: "codex",
      model: "gpt-5",
      options: [{ id: "reasoningEffort", value: "high" }],
    };
    const parsed = yield* decodeModelSelection(old);
    assert.isFalse("routeId" in parsed);
    assert.deepStrictEqual(yield* encodeModelSelection(parsed), old);
  }),
);

it.effect("ModelSelection drops an unreadable route instead of failing", () =>
  Effect.gen(function* () {
    const parsed = yield* decodeModelSelection({ instanceId: "codex", model: "gpt-5", routeId: 7 });
    assert.deepStrictEqual(parsed, {
      instanceId: ProviderInstanceId.make("codex"),
      model: "gpt-5",
    });
  }),
);
