/**
 * FleetApprovalKeys - owner device keys this host trusts to sign fleet approvals. A key counts only
 * while the session that registered it here is live, and only for what that session's scopes allow
 * (trust design 5.1). Hosts never hold approval keys for themselves or for each other.
 *
 * @module FleetApprovalKeys
 */
import {
  AuthSessionId,
  FleetError,
  type AuthEnvironmentScope,
  type FleetApprovalKeyRegisterInput,
} from "@t3tools/contracts";
import { computeDpopJwkThumbprint, DpopPublicJwk } from "@t3tools/shared/dpop";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import * as SessionStore from "../auth/SessionStore.ts";
import * as FleetStore from "./FleetStore.ts";

/** The live session behind an approval key, as this host knows it now. */
export interface Approver {
  readonly keyId: string;
  readonly sessionId: AuthSessionId;
  readonly scopes: ReadonlyArray<AuthEnvironmentScope>;
}

/** How the fleet reads this host's sessions. */
export class FleetSessions extends Context.Service<
  FleetSessions,
  {
    /** The session's scopes while it is live; None once it ended or was revoked. */
    readonly liveScopes: (
      sessionId: AuthSessionId,
    ) => Effect.Effect<Option.Option<ReadonlyArray<AuthEnvironmentScope>>>;
  }
>()("t3/fleet/FleetApprovalKeys/FleetSessions") {}

export const layerSessions = Layer.effect(
  FleetSessions,
  Effect.gen(function* () {
    const sessions = yield* SessionStore.SessionStore;
    return FleetSessions.of({
      liveScopes: Effect.fn("FleetSessions.liveScopes")(function* (sessionId: AuthSessionId) {
        // An unreadable session store trusts no key.
        const active = yield* sessions.listActive().pipe(Effect.orElseSucceed(() => []));
        return Option.fromNullishOr(active.find((session) => session.sessionId === sessionId)).pipe(
          Option.map((session) => session.scopes),
        );
      }),
    });
  }),
);

const ApprovalKey = Schema.Struct({
  keyId: Schema.String,
  jwk: DpopPublicJwk,
  sessionId: AuthSessionId,
  registeredAt: Schema.String,
});

const decodeJwk = Schema.decodeUnknownOption(DpopPublicJwk);

export class FleetApprovalKeys extends Context.Service<
  FleetApprovalKeys,
  {
    /** Binds the key to the calling session; registering the same key again rebinds it. */
    readonly register: (
      input: FleetApprovalKeyRegisterInput,
      sessionId: AuthSessionId,
    ) => Effect.Effect<{ readonly keyId: string }, FleetError>;
    readonly approver: (keyId: string) => Effect.Effect<Option.Option<Approver>, FleetError>;
  }
>()("t3/fleet/FleetApprovalKeys") {}

const storeFailure = (cause: FleetStore.FleetStoreError) =>
  new FleetError({ reason: "failed", detail: cause.message });

export const make = Effect.gen(function* () {
  const store = yield* FleetStore.FleetStore;
  const sessions = yield* FleetSessions;

  const register = Effect.fn("FleetApprovalKeys.register")(function* (
    input: FleetApprovalKeyRegisterInput,
    sessionId: AuthSessionId,
  ) {
    const decoded = decodeJwk(input.jwk);
    if (Option.isNone(decoded)) {
      return yield* new FleetError({
        reason: "invalid",
        detail: "An approval key is a P-256 public key.",
      });
    }
    const jwk = {
      kty: decoded.value.kty,
      crv: decoded.value.crv,
      x: decoded.value.x,
      y: decoded.value.y,
    };
    const keyId = computeDpopJwkThumbprint(jwk);
    yield* store
      .write("approval-keys", keyId, ApprovalKey, {
        keyId,
        jwk,
        sessionId,
        registeredAt: DateTime.formatIso(yield* DateTime.now),
      })
      .pipe(Effect.mapError(storeFailure));
    return { keyId };
  });

  const approver = Effect.fn("FleetApprovalKeys.approver")(function* (keyId: string) {
    const key = yield* store
      .read("approval-keys", keyId, ApprovalKey)
      .pipe(Effect.mapError(storeFailure));
    if (Option.isNone(key)) return Option.none<Approver>();
    const scopes = yield* sessions.liveScopes(key.value.sessionId);
    if (Option.isNone(scopes)) {
      yield* store.remove("approval-keys", keyId).pipe(Effect.ignore({ log: true }));
      return Option.none<Approver>();
    }
    return Option.some({ keyId, sessionId: key.value.sessionId, scopes: scopes.value });
  });

  return FleetApprovalKeys.of({ register, approver });
});

export const layer = Layer.effect(FleetApprovalKeys, make);
