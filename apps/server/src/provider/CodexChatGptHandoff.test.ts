import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { assert, it } from "@effect/vitest";
import { EnvironmentId, ProviderInstanceId } from "@t3tools/contracts";
import * as ProviderAuthFlow from "@t3tools/provider-core/server/providerAuthFlow";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";

import { subscribeChatGptHandoff, withoutClientProfileTransfer } from "./CodexChatGptHandoff.ts";

const instanceId = ProviderInstanceId.make("codex");

it.effect("fleet builds never pass a ChatGPT profile through a client", () =>
  Effect.gen(function* () {
    const refused = yield* subscribeChatGptHandoff(
      {
        instanceId,
        environmentId: EnvironmentId.make("env-destination"),
        attemptId: "attempt-1",
        returnUrl: "https://app.example/welcome",
        profile: null,
      },
      "owner",
      undefined,
      true,
    ).pipe(Stream.runDrain, Effect.flip);
    assert.equal(
      refused.detail,
      "In a fleet, hosts share Codex's ChatGPT sign-in among themselves; it does not pass through this device.",
    );

    const controller = yield* ProviderAuthFlow.make({
      instanceId,
      credentialBinding: { owner: "t3", key: "codex-chatgpt-test" },
      methods: Effect.succeed([]),
      authenticate: () => Effect.void,
      logout: Effect.void,
    });
    const transferable = { ...controller, importProfile: () => Effect.die("transfer") };
    assert.isDefined(transferable.importProfile);
    assert.isUndefined(withoutClientProfileTransfer(transferable).importProfile);
  }).pipe(Effect.scoped, Effect.provide(NodeCrypto.layer)),
);
