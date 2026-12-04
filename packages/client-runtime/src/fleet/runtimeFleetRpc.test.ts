import {
  AuthAccessWriteScope,
  AuthOrchestrationReadScope,
  EnvironmentId,
  WS_METHODS,
  type AuthEnvironmentScope,
  type AuthSessionState,
  type ServerProvider,
} from "@t3tools/contracts";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { Atom, AtomRegistry, AsyncResult } from "effect/reactivity";
import { vi } from "vite-plus/test";

import { EnvironmentRegistry } from "../connection/registry.ts";
import { EnvironmentSupervisor } from "../connection/supervisor.ts";
import type { RpcSession } from "../rpc/session.ts";
import { makeRuntimeFleetRpc } from "./runtimeFleetRpc.ts";

vi.mock("../state/session.ts", () => ({
  createEnvironmentSessionAtoms: () => ({ sessionStateAtom: sessions }),
}));
const sessions = Atom.family((_id: EnvironmentId) =>
  Atom.make<AsyncResult.AsyncResult<AuthSessionState, string>>(AsyncResult.initial()),
);
const env = EnvironmentId.make("host");
const grant = (scopes: ReadonlyArray<AuthEnvironmentScope>): AuthSessionState => ({
  authenticated: true,
  auth: {
    policy: "remote-reachable",
    bootstrapMethods: [],
    sessionMethods: [],
    sessionCookieName: "test",
  },
  scopes,
  permissions: scopes,
});

describe("runtime fleet rpc", () => {
  it.effect("sends a guarded fleet call when the host's session grants its scope", () =>
    Effect.gen(function* () {
      let sent = 0;
      const client = {
        [WS_METHODS.fleetApprovalKeyRegister]: () =>
          Effect.sync(() => {
            sent += 1;
            return { registered: true };
          }),
      };
      const supervisor = {
        target: { environmentId: env, label: "host" },
        session: yield* SubscriptionRef.make(Option.some({ client } as unknown as RpcSession)),
      } as unknown as EnvironmentSupervisor["Service"];
      const runtime = Atom.runtime(
        Layer.succeed(EnvironmentRegistry, {
          run: (_id: EnvironmentId, effect: Effect.Effect<unknown>) =>
            Effect.provideService(effect, EnvironmentSupervisor, supervisor),
        } as unknown as EnvironmentRegistry["Service"]),
      );
      const registry = AtomRegistry.make();
      registry.mount(sessions(env));
      yield* Effect.addFinalizer(() => Effect.sync(() => registry.dispose()));
      const rpc = makeRuntimeFleetRpc({
        registry,
        runtime,
        providers: () => Atom.make<ReadonlyArray<ServerProvider> | null>(null),
      });
      const register = rpc.registerApprovalKey(env, {
        jwk: { kty: "EC", crv: "P-256", x: "x", y: "y" },
      });

      registry.set(sessions(env), AsyncResult.success(grant([AuthOrchestrationReadScope])));
      const refused = yield* Effect.flip(register);
      expect(refused.reason).toBe("refused");
      expect(sent).toBe(0);

      registry.set(sessions(env), AsyncResult.success(grant([AuthAccessWriteScope])));
      yield* register;
      expect(sent).toBe(1);
    }),
  );
});
