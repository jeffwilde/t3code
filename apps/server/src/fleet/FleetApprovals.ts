/**
 * FleetApprovals - this host's own check of an owner approval before it acts on it (trust design
 * 5.3, steps 1-5): the signature, a key one of this host's live sessions registered, that session's
 * scopes for the change, this host among the targets, and the approval's time window.
 *
 * @module FleetApprovals
 */
import {
  AuthProvidersManageScope,
  AuthStandardClientScopes,
  FLEET_OPERATION_REQUIRED_SCOPES,
  FleetError,
  FleetOperationKind,
  ServerSettingsPatch,
  requiredScopesForServerSettingsPatch,
  type AuthEnvironmentScope,
  type EnvironmentId,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import * as FleetApprovalKeys from "./FleetApprovalKeys.ts";
import { decodeFleetApproval, type FleetApprovalPayload } from "./fleetApproval.ts";

export interface ApprovedPayload extends FleetApprovalPayload {
  readonly kind: FleetOperationKind;
}

const isOperationKind = Schema.is(FleetOperationKind);

export class FleetApprovalRefused extends Schema.TaggedError<FleetApprovalRefused>()(
  "FleetApprovalRefused",
  {
    reason: Schema.Literals([
      "malformed",
      "unknown-approver",
      "insufficient-scope",
      "not-a-target",
      "expired",
    ]),
  },
) {
  override get message(): string {
    switch (this.reason) {
      case "malformed":
        return "The approval is not a valid owner approval.";
      case "unknown-approver":
        return "Approve from a device paired with this host.";
      case "insufficient-scope":
        return "The device that approved lacks the access this change needs on this host.";
      case "not-a-target":
        return "The approval does not name this host.";
      case "expired":
        return "The approval has expired; approve the change again.";
    }
  }
}

export interface VerifiedApproval {
  readonly payload: ApprovedPayload;
  readonly approver: FleetApprovalKeys.Approver;
}

/**
 * Configuration can also change outside statements, so a configuration statement expires within a
 * week; membership, credentials, the policy and revocations never do (trust design 5.3 step 5).
 */
const CONFIGURATION_KINDS: ReadonlySet<string> = new Set([
  "agent.enable",
  "agent.disable",
  "agent.configure",
  "settings.change",
  "route.setup",
  "config.change-request",
]);
const MAX_FUTURE_SECONDS = 300;
const MAX_LIFETIME_SECONDS = 7 * 24 * 60 * 60;

const SettingsChangeBody = Schema.Struct({
  patch: ServerSettingsPatch,
  providerInstanceMutation: Schema.optionalKey(Schema.Unknown),
});
const decodeSettingsChangeBody = Schema.decodeUnknownOption(SettingsChangeBody);

/**
 * Scopes the approving session must hold on this host: the kind's plus what its body needs, as the
 * same change on one host would. A member receives the fleet's credentials, so adding one takes an
 * owner-grade session. None when the body does not decode.
 */
export function requiredApprovalScopes(
  payload: ApprovedPayload,
): Option.Option<ReadonlyArray<AuthEnvironmentScope>> {
  if (payload.kind === "host.add") return Option.some(AuthStandardClientScopes);
  const base = FLEET_OPERATION_REQUIRED_SCOPES[payload.kind];
  if (payload.kind !== "settings.change") return Option.some(base);
  return decodeSettingsChangeBody(payload.body).pipe(
    Option.map((body) => [
      ...new Set([
        ...base,
        ...requiredScopesForServerSettingsPatch(body.patch),
        ...(body.providerInstanceMutation === undefined ? [] : [AuthProvidersManageScope]),
      ]),
    ]),
  );
}

/** Steps 4-5 of the time window: not from the future, and within its lifetime where it has one. */
export function approvalWithinWindow(payload: FleetApprovalPayload, nowSeconds: number): boolean {
  if (payload.iat > nowSeconds + MAX_FUTURE_SECONDS) return false;
  if (!CONFIGURATION_KINDS.has(payload.kind)) return true;
  return (
    payload.exp !== undefined &&
    payload.exp - payload.iat <= MAX_LIFETIME_SECONDS &&
    payload.exp > nowSeconds
  );
}

export class FleetApprovals extends Context.Service<
  FleetApprovals,
  {
    readonly verify: (
      approval: string,
      self: EnvironmentId,
    ) => Effect.Effect<VerifiedApproval, FleetApprovalRefused | FleetError>;
  }
>()("t3/fleet/FleetApprovals") {}

export const make = Effect.gen(function* () {
  const keys = yield* FleetApprovalKeys.FleetApprovalKeys;

  const verify = Effect.fn("FleetApprovals.verify")(function* (
    approval: string,
    self: EnvironmentId,
  ) {
    const decoded = decodeFleetApproval(approval);
    if (Option.isNone(decoded) || !isOperationKind(decoded.value.payload.kind)) {
      return yield* new FleetApprovalRefused({ reason: "malformed" });
    }
    const payload = decoded.value.payload as ApprovedPayload;
    const approver = yield* keys.approver(decoded.value.keyId);
    if (Option.isNone(approver)) {
      return yield* new FleetApprovalRefused({ reason: "unknown-approver" });
    }
    const required = requiredApprovalScopes(payload);
    if (Option.isNone(required)) return yield* new FleetApprovalRefused({ reason: "malformed" });
    if (required.value.some((scope) => !approver.value.scopes.includes(scope))) {
      return yield* new FleetApprovalRefused({ reason: "insufficient-scope" });
    }
    if (!payload.targets.includes(self)) {
      return yield* new FleetApprovalRefused({ reason: "not-a-target" });
    }
    const nowSeconds = Math.floor(DateTime.toEpochMillis(yield* DateTime.now) / 1_000);
    if (!approvalWithinWindow(payload, nowSeconds)) {
      return yield* new FleetApprovalRefused({ reason: "expired" });
    }
    return { payload, approver: approver.value } satisfies VerifiedApproval;
  });

  return FleetApprovals.of({ verify });
});

export const layer = Layer.effect(FleetApprovals, make);
