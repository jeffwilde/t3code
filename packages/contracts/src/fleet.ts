import type * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import type * as Stream from "effect/Stream";

import {
  AuthAccessWriteScope,
  AuthEnvironmentMaintainScope,
  AuthProvidersManageScope,
  AuthSettingsWriteScope,
  AuthStandardClientScopes,
  type AuthEnvironmentScope,
} from "./auth.ts";
import {
  EnvironmentId,
  ForwardCompatibleArray,
  ForwardCompatibleOptional,
  IsoDateTime,
  ProjectId,
  TrimmedNonEmptyString,
} from "./baseSchemas.ts";
import { OrchestrationMessageContext } from "./composerContext.ts";
import { InstallationEvidence } from "./environment.ts";
import { ModelSelection } from "./modelSelection.ts";
import {
  ProviderDriverKind,
  ProviderInstanceConfig,
  ProviderInstanceId,
  ProviderInstanceMutation,
} from "./providerInstance.ts";
import { CredentialScope, ProviderAuthInteraction, ProviderAuthResponse } from "./providerSetup.ts";
import { ProviderBurnRouteSetupState } from "./providerUsageLimits.ts";
import { requiredScopesForServerSettingsPatch, ServerSettingsPatch } from "./settings.ts";

/**
 * Fleet contracts: a fleet is a set of hosts that each run agents; clients are shells over it.
 * Free text in these records is redacted on the host before it is stored, published or sent.
 */

const FleetId = TrimmedNonEmptyString.check(Schema.isMaxLength(128));
// Redacted, neutral text: never a token, never a command for the user to run.
const FleetText = TrimmedNonEmptyString.check(Schema.isMaxLength(2_048));
const AdapterKind = TrimmedNonEmptyString.check(Schema.isMaxLength(64));

/** One vocabulary for repair descriptors, skill `t3-handles`, installation skills and change requests. */
export const RepairKind = Schema.Literals([
  "provider.version",
  "provider.missing",
  "provider.auth",
  "provider.compat",
  "agent.enable",
  "agent.disable",
  "agent.configure",
  "route.setup",
  "settings.change",
  "server.version",
  "client.version",
  "host.add",
  "host.remove",
]);
export type RepairKind = typeof RepairKind.Type;

export const FleetOperationKind = Schema.Literals([
  "agent.enable",
  "agent.disable",
  "agent.configure",
  "settings.change",
  "route.setup",
  "credential.propagate",
  "credential.rotate",
  "config.change-request",
  "host.add",
  "host.remove",
  "policy.change",
  "credential.revoke",
]);
export type FleetOperationKind = typeof FleetOperationKind.Type;

/** `app-owned`: the app writes the setting. `declared`: an external system owns it. */
export const ConfigOwnership = Schema.Literals(["app-owned", "declared"]);
export type ConfigOwnership = typeof ConfigOwnership.Type;

export const ClientPlatform = Schema.Literals(["desktop", "web", "android", "ios"]);
export type ClientPlatform = typeof ClientPlatform.Type;

/** What a client knows about how it was installed. Skills, not the product, name the route. */
export const ClientInstallationEvidence = Schema.Struct({
  platform: ClientPlatform,
  appVersion: Schema.optionalKey(TrimmedNonEmptyString),
  executableRealPath: Schema.optionalKey(TrimmedNonEmptyString),
  /** Android `installingPackageName`; a desktop package type such as `deb` or `appimage`. */
  installerPackage: Schema.optionalKey(TrimmedNonEmptyString),
  readOnly: Schema.Boolean,
  selfUpdatable: Schema.Boolean,
});
export type ClientInstallationEvidence = typeof ClientInstallationEvidence.Type;

/** How a provider CLI was installed, from the maintenance resolver's classification. */
export const ProviderInstallManager = Schema.Literals([
  "npm",
  "pnpm",
  "bun",
  "yarn",
  "vite-plus",
  "homebrew",
  "mise",
  "macports",
  "chocolatey",
  "winget",
  "native",
  "nix-store",
  "t3-managed",
  "unknown",
]);
export type ProviderInstallManager = typeof ProviderInstallManager.Type;

export const ProviderInstallEvidence = Schema.Struct({
  manager: ProviderInstallManager,
  executableRealPath: Schema.optionalKey(TrimmedNonEmptyString),
  packageName: Schema.optionalKey(TrimmedNonEmptyString),
  storePrefix: Schema.optionalKey(TrimmedNonEmptyString),
  readOnly: Schema.optionalKey(Schema.Boolean),
});
export type ProviderInstallEvidence = typeof ProviderInstallEvidence.Type;

export const RepairAction = Schema.Literals([
  "fix-with-agent",
  "sign-in",
  "retry",
  "update-client",
]);
export type RepairAction = typeof RepairAction.Type;

/** Replaces prose wherever the product would otherwise send the user out of the app. */
export const RepairDescriptor = Schema.Struct({
  kind: RepairKind,
  subject: Schema.Struct({
    environmentId: Schema.optionalKey(EnvironmentId),
    instanceId: Schema.optionalKey(ProviderInstanceId),
    driver: Schema.optionalKey(ProviderDriverKind),
    client: Schema.optionalKey(ClientInstallationEvidence),
  }),
  /** Redacted neutral facts, e.g. `installed: 1.0.92`, `declared: 1.0.100`, `manager: nix-store`. */
  facts: Schema.Record(TrimmedNonEmptyString.check(Schema.isMaxLength(64)), FleetText).check(
    Schema.isMaxProperties(32),
  ),
  actions: ForwardCompatibleArray(RepairAction),
});
export type RepairDescriptor = typeof RepairDescriptor.Type;

/**
 * The owner's approval of one operation: a compact JWS (ES256, `typ: "t3-fleet-approval+jwt"`) over
 * `{ v, id, kind, targets, iat, exp?, body }`, signed by an owner device key registered with
 * `fleet.approvalKey.register`. Every recipient verifies it itself before acting; a coordinator
 * cannot reuse it for another operation or host.
 */
export const OwnerProof = Schema.Struct({
  approval: Schema.String.check(Schema.isMaxLength(16_384)),
});
export type OwnerProof = typeof OwnerProof.Type;

/** Who the owner-identity adapter says the owner is. */
export const OwnerSession = Schema.Struct({
  kind: AdapterKind,
  subject: FleetText,
  label: Schema.optionalKey(FleetText),
});
export type OwnerSession = typeof OwnerSession.Type;

/** What clients and records show of an approval. The approval itself stays with the operation. */
export const OwnerProofSummary = Schema.Struct({
  /** The approving device key's label. */
  approver: Schema.optionalKey(FleetText),
  expiresAt: Schema.optionalKey(IsoDateTime),
});
export type OwnerProofSummary = typeof OwnerProofSummary.Type;

export const FleetMember = Schema.Struct({
  environmentId: EnvironmentId,
  name: TrimmedNonEmptyString,
  origin: TrimmedNonEmptyString,
  /** Pinned at pairing time; absent until the member is linked. */
  hostKeyFingerprint: Schema.optionalKey(TrimmedNonEmptyString),
  addedAt: Schema.optionalKey(IsoDateTime),
  /** The owner approval that added this member. */
  addedBy: Schema.optionalKey(OwnerProofSummary),
});
export type FleetMember = typeof FleetMember.Type;

/** How an agent's change reaches the fleet. Both modes exist for every installation (S9). */
export const ChangePush = Schema.Literals(["merge", "pull-request"]);
export type ChangePush = typeof ChangePush.Type;
export const ChangeDeploy = Schema.Literals(["automatic", "ask"]);
export type ChangeDeploy = typeof ChangeDeploy.Type;

export const ChangePolicy = Schema.Struct({
  push: ChangePush,
  deploy: ChangeDeploy,
  /** Keyed by `RepairKind` or `FleetOperationKind`; unknown kinds are kept for newer hosts. */
  perKind: Schema.optionalKey(
    Schema.Record(
      TrimmedNonEmptyString,
      Schema.Struct({
        push: Schema.optionalKey(ChangePush),
        deploy: Schema.optionalKey(ChangeDeploy),
      }),
    ),
  ),
});
export type ChangePolicy = typeof ChangePolicy.Type;

/**
 * The deploy service's latest report on a host. `deploying`, `awaiting-approval` and
 * `waiting-for-idle` (a switch waiting for running turns to end) are in progress; `idle` means the
 * host runs `revision`, which is absent when nothing was fetched or deployed.
 */
export const DeployReport = Schema.Struct({
  revision: Schema.optionalKey(TrimmedNonEmptyString),
  phase: Schema.Literals([
    "deployed",
    "failed",
    "deploying",
    "awaiting-approval",
    "waiting-for-idle",
    "idle",
    "not-configured",
  ]),
  finishedAt: IsoDateTime,
  detail: Schema.optionalKey(FleetText),
});
export type DeployReport = typeof DeployReport.Type;

const AdapterRef = Schema.Struct({
  kind: AdapterKind,
  config: Schema.optionalKey(Schema.Record(Schema.String, Schema.Json)),
});

export const InstallationSkillRef = Schema.Struct({
  id: TrimmedNonEmptyString,
  /** Relative to the directory holding `installation.json`. */
  path: TrimmedNonEmptyString,
  handles: ForwardCompatibleArray(RepairKind),
  /**
   * Globs in the configuration repository this skill's kinds may change. A change outside them is
   * never pushed or deployed automatically, and a skill without them never qualifies for automatic.
   */
  files: Schema.optionalKey(Schema.Array(TrimmedNonEmptyString)),
});
export type InstallationSkillRef = typeof InstallationSkillRef.Type;

/**
 * `installation.json`, read only from a path the server user cannot write. Field names are final;
 * an installation without one gets the product defaults.
 */
export const InstallationDeclaration = Schema.Struct({
  schemaVersion: Schema.Literal(1),
  route: Schema.optionalKey(
    Schema.Struct({
      id: TrimmedNonEmptyString,
      label: TrimmedNonEmptyString,
      fleetWide: Schema.optionalKey(Schema.Boolean),
    }),
  ),
  configOwnership: Schema.optionalKey(ConfigOwnership),
  configRepository: Schema.optionalKey(
    Schema.Struct({ kind: Schema.Literal("git"), localPath: TrimmedNonEmptyString }),
  ),
  ownerIdentity: Schema.optionalKey(AdapterRef),
  directory: Schema.optionalKey(AdapterRef),
  pairing: Schema.optionalKey(AdapterRef),
  changePolicy: Schema.optionalKey(ChangePolicy),
  /** Where the installation's deploy service writes its report and reads ask-first approvals. */
  deploy: Schema.optionalKey(
    Schema.Struct({
      reportPath: Schema.optionalKey(TrimmedNonEmptyString),
      approvalsDir: Schema.optionalKey(TrimmedNonEmptyString),
    }),
  ),
  providers: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        driver: ProviderDriverKind,
        declaredVersion: Schema.optionalKey(TrimmedNonEmptyString),
      }),
    ),
  ),
  skills: Schema.optionalKey(Schema.Array(InstallationSkillRef)),
});
export type InstallationDeclaration = typeof InstallationDeclaration.Type;

/** `fleet-bootstrap.json`, shipped beside a client installer in a path the app cannot write. */
export const ClientBootstrap = Schema.Struct({
  schemaVersion: Schema.Literal(1),
  ownerIdentity: Schema.optionalKey(AdapterRef),
  directory: Schema.optionalKey(AdapterRef),
  pairing: Schema.optionalKey(AdapterRef),
});
export type ClientBootstrap = typeof ClientBootstrap.Type;

export const FleetHostProvider = Schema.Struct({
  instanceId: ProviderInstanceId,
  driver: ProviderDriverKind,
  /** The instance's own name where it has one, such as a registry agent's. */
  displayName: Schema.optionalKey(FleetText),
  enabled: Schema.Boolean,
  installed: Schema.Boolean,
  version: Schema.optionalKey(TrimmedNonEmptyString),
  wantedVersion: Schema.optionalKey(TrimmedNonEmptyString),
  upstreamLatest: Schema.optionalKey(TrimmedNonEmptyString),
  auth: Schema.Struct({
    status: Schema.Literals(["authenticated", "unauthenticated", "unknown"]),
    scope: ForwardCompatibleOptional(CredentialScope),
    /** A label or fingerprint; never an email unless the installation allows it. */
    account: Schema.optionalKey(FleetText),
    /** A domain-separated SHA-256 fingerprint of the credential, never a raw prefix. */
    keyFingerprint: Schema.optionalKey(TrimmedNonEmptyString),
  }),
  routes: Schema.optionalKey(
    ForwardCompatibleArray(
      Schema.Struct({ id: TrimmedNonEmptyString, setupState: ProviderBurnRouteSetupState }),
    ),
  ),
  repair: Schema.optionalKey(ForwardCompatibleArray(RepairDescriptor)),
});
export type FleetHostProvider = typeof FleetHostProvider.Type;

/** A public JSON Web Key. */
const PublicJwk = Schema.Record(Schema.String, Schema.Json);

export const FleetHostCredential = Schema.Struct({
  credentialId: FleetId,
  mode: CredentialScope,
  fingerprint: Schema.optionalKey(TrimmedNonEmptyString),
  /** For a brokered credential: the host that holds it and hands out short-lived tokens. */
  custodian: Schema.optionalKey(EnvironmentId),
  /** For a brokered Codex sign-in: the account every member's tokens must belong to. */
  chatgptAccountId: Schema.optionalKey(TrimmedNonEmptyString),
  /**
   * Removed hosts that keep this credential, or tokens issued from it, until it is rotated
   * (a new sign-in shared under a new grant). The client offers that rotation.
   */
  exposedTo: Schema.optionalKey(
    ForwardCompatibleArray(Schema.Struct({ environmentId: EnvironmentId, since: IsoDateTime })),
  ),
});
export type FleetHostCredential = typeof FleetHostCredential.Type;

/** A host as the owner's client read it from that host: what the other members pin. */
export const FleetHostIdentity = Schema.Struct({
  environmentId: EnvironmentId,
  name: TrimmedNonEmptyString,
  origin: TrimmedNonEmptyString,
  signing: PublicJwk,
  sealing: PublicJwk,
});
export type FleetHostIdentity = typeof FleetHostIdentity.Type;

/** A standing credential grant: which credential the fleet shares and how (trust design 7.3). */
export const FleetCredentialGrant = Schema.Struct({
  credentialId: FleetId,
  instanceId: ProviderInstanceId,
  methodId: TrimmedNonEmptyString,
  mode: CredentialScope,
  fingerprint: Schema.optionalKey(TrimmedNonEmptyString),
  custodian: Schema.optionalKey(EnvironmentId),
  chatgptAccountId: Schema.optionalKey(TrimmedNonEmptyString),
  /** For a key that renews itself: the sign-in host, whose renewed keys holders take in its place. */
  renewer: Schema.optionalKey(EnvironmentId),
});
export type FleetCredentialGrant = typeof FleetCredentialGrant.Type;

/** A grant as a request names it; a host refuses a credential statement without `credentialId` and `mode`. */
const FleetCredentialGrantRequestFields = {
  ...FleetCredentialGrant.fields,
  credentialId: Schema.optionalKey(FleetId),
  mode: Schema.optionalKey(CredentialScope),
};

/** A host's status as it publishes it. No secrets or tokens; free text is redacted. */
export const FleetHostRecord = Schema.Struct({
  environmentId: EnvironmentId,
  name: TrimmedNonEmptyString,
  observedAt: IsoDateTime,
  serverVersion: TrimmedNonEmptyString,
  installation: Schema.Struct({
    route: Schema.optionalKey(
      Schema.Struct({ id: TrimmedNonEmptyString, label: TrimmedNonEmptyString }),
    ),
    evidence: InstallationEvidence,
    configOwnership: ConfigOwnership,
    /** Content hash of each declared skill, so drift between hosts is visible. */
    skillHashes: Schema.Record(TrimmedNonEmptyString, TrimmedNonEmptyString),
    declarationTrusted: Schema.Boolean,
  }),
  change: Schema.Struct({
    policy: ChangePolicy,
    deployedRevision: Schema.optionalKey(TrimmedNonEmptyString),
    // A phase a newer deploy service adds drops the report, not the whole host record.
    lastDeploy: ForwardCompatibleOptional(DeployReport),
  }),
  providers: ForwardCompatibleArray(FleetHostProvider),
  /** The host's public keys: `signing` checks its fleet requests, `sealing` encrypts credentials to it. */
  hostKeys: Schema.optionalKey(Schema.Struct({ signing: PublicJwk, sealing: PublicJwk })),
  credentials: Schema.optionalKey(ForwardCompatibleArray(FleetHostCredential)),
});
export type FleetHostRecord = typeof FleetHostRecord.Type;

const JsonObject = Schema.Record(Schema.String, Schema.Json);

/** What a client asks the fleet to do. Secrets never ride here: they go through sign-in flows. */
export const FleetOperationRequest = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("agent.enable"),
    driver: ProviderDriverKind,
    instanceId: Schema.optionalKey(ProviderInstanceId),
    instance: Schema.optionalKey(ProviderInstanceConfig),
  }),
  Schema.Struct({ kind: Schema.Literal("agent.disable"), instanceId: ProviderInstanceId }),
  Schema.Struct({
    kind: Schema.Literal("agent.configure"),
    instanceId: ProviderInstanceId,
    instance: ProviderInstanceConfig,
  }),
  /** A server settings patch; each recipient decodes it with its own settings schema. */
  Schema.Struct({
    kind: Schema.Literal("settings.change"),
    patch: JsonObject,
    providerInstanceMutation: Schema.optionalKey(ProviderInstanceMutation),
  }),
  Schema.Struct({
    kind: Schema.Literal("route.setup"),
    instanceId: ProviderInstanceId,
    routeId: TrimmedNonEmptyString,
    makeDefault: Schema.optionalKey(Schema.Boolean),
  }),
  Schema.Struct({
    kind: Schema.Literal("credential.propagate"),
    ...FleetCredentialGrantRequestFields,
    /**
     * Replace a different existing key. With `replacesFingerprint`, only that key (the approval card
     * showed both); without it, whatever key a host holds for this instance and method, which is
     * what the one tap that shares a sign-in approves.
     */
    replace: Schema.optionalKey(Schema.Boolean),
    /** The one local credential the approval card showed as replaced. */
    replacesFingerprint: Schema.optionalKey(TrimmedNonEmptyString),
  }),
  Schema.Struct({
    kind: Schema.Literal("credential.rotate"),
    ...FleetCredentialGrantRequestFields,
  }),
  Schema.Struct({
    kind: Schema.Literal("config.change-request"),
    repair: RepairDescriptor,
    summary: FleetText,
  }),
  Schema.Struct({
    kind: Schema.Literal("host.add"),
    /** The added hosts, as the owner's client read them from each host itself (trust design 4.2). */
    hosts: Schema.optionalKey(Schema.Array(FleetHostIdentity)),
    /** For the added hosts only: the members they join and the grants they hold. */
    newHost: Schema.optionalKey(
      Schema.Struct({
        members: Schema.Array(FleetHostIdentity),
        grants: Schema.Array(FleetCredentialGrant),
      }),
    ),
    /** @deprecated The client redeems a pairing offer itself; never sent to a coordinator. */
    pairingOffer: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(4_096))),
    /** @deprecated Use `hosts`. */
    name: Schema.optionalKey(TrimmedNonEmptyString),
    /** @deprecated Use `hosts`; a member record is never a key source. */
    member: Schema.optionalKey(FleetMember),
  }),
  Schema.Struct({ kind: Schema.Literal("host.remove"), environmentId: EnvironmentId }),
  /** Deletes a fleet credential wherever it is held; delivered like a removal. */
  Schema.Struct({
    kind: Schema.Literal("credential.revoke"),
    credentialId: FleetId,
    fingerprint: Schema.optionalKey(TrimmedNonEmptyString),
  }),
  /** The installation's change policy (S9); every host asks first, whatever the policy says. */
  Schema.Struct({ kind: Schema.Literal("policy.change"), policy: ChangePolicy }),
]);
export type FleetOperationRequest = typeof FleetOperationRequest.Type;

export const FleetOperationHostPhase = Schema.Literals([
  "pending",
  "running",
  "succeeded",
  "failed",
  "skipped",
  "needs-user",
]);
export type FleetOperationHostPhase = typeof FleetOperationHostPhase.Type;

export const FleetOperationPhase = Schema.Literals([
  "running",
  "succeeded",
  "partial",
  "failed",
  "cancelled",
]);
export type FleetOperationPhase = typeof FleetOperationPhase.Type;

/** What a host needs from the user; answered with `fleet.operation.respond`. */
export const FleetOperationInteraction = Schema.Union([
  /** The UI half of a split sign-in run by this host. */
  Schema.Struct({
    type: Schema.Literal("provider-auth"),
    id: FleetId,
    instanceId: ProviderInstanceId,
    interaction: ProviderAuthInteraction,
  }),
  /** Ask-first: the exact change and where it goes. */
  Schema.Struct({
    type: Schema.Literal("approval"),
    id: FleetId,
    summary: FleetText,
    revision: Schema.optionalKey(TrimmedNonEmptyString),
    /** The hosts the change applies to, when not every host in the operation. */
    hosts: Schema.optionalKey(Schema.Array(EnvironmentId)),
  }),
  /** Per-host fallback: run this host's normal sign-in flow, then the row moves on. */
  Schema.Struct({
    type: Schema.Literal("sign-in"),
    id: FleetId,
    instanceId: ProviderInstanceId,
    methodId: Schema.optionalKey(TrimmedNonEmptyString),
  }),
]);
export type FleetOperationInteraction = typeof FleetOperationInteraction.Type;

/** Why a host refused or stopped its step. */
export const FleetOperationHostReason = Schema.Literals([
  "unknown-approver",
  "insufficient-scope",
  "expired",
  "superseded",
  "identity-changed",
  "credential-locked-by-policy",
]);
export type FleetOperationHostReason = typeof FleetOperationHostReason.Type;

export const FleetOperationHost = Schema.Struct({
  phase: FleetOperationHostPhase,
  reason: ForwardCompatibleOptional(FleetOperationHostReason),
  detail: Schema.optionalKey(FleetText),
  interaction: ForwardCompatibleOptional(FleetOperationInteraction),
});
export type FleetOperationHost = typeof FleetOperationHost.Type;

/** Durable, with per-host progress, so a disconnected client can reattach. */
export const FleetOperation = Schema.Struct({
  id: FleetId,
  kind: FleetOperationKind,
  request: FleetOperationRequest,
  requestedBy: OwnerProofSummary,
  createdAt: IsoDateTime,
  coordinator: EnvironmentId,
  hosts: Schema.Record(EnvironmentId, FleetOperationHost),
  phase: FleetOperationPhase,
});
export type FleetOperation = typeof FleetOperation.Type;

export const FleetMembersInput = Schema.Struct({});
export const FleetMembersResult = Schema.Struct({
  members: ForwardCompatibleArray(FleetMember),
  /** Hosts the installation's directory lists that this host has not pinned: never members. */
  candidates: Schema.optionalKey(ForwardCompatibleArray(FleetMember)),
});
export type FleetMembersResult = typeof FleetMembersResult.Type;

/** Absent `environmentId` reads this host's own record; a member's is its last published one. */
export const FleetHostRecordInput = Schema.Struct({
  environmentId: Schema.optionalKey(EnvironmentId),
});
export type FleetHostRecordInput = typeof FleetHostRecordInput.Type;

export const FleetOperationStartInput = Schema.Struct({
  request: FleetOperationRequest,
  proof: OwnerProof,
  /** Absent means every member. */
  hosts: Schema.optionalKey(Schema.Array(EnvironmentId)),
});
export type FleetOperationStartInput = typeof FleetOperationStartInput.Type;

export const FleetOperationInput = Schema.Struct({ operationId: FleetId });
export type FleetOperationInput = typeof FleetOperationInput.Type;

export const FleetOperationResponse = Schema.Union([
  Schema.Struct({ type: Schema.Literal("provider-auth"), response: ProviderAuthResponse }),
  Schema.Struct({ type: Schema.Literal("approval"), approved: Schema.Boolean }),
]);
export type FleetOperationResponse = typeof FleetOperationResponse.Type;

export const FleetOperationRespondInput = Schema.Struct({
  operationId: FleetId,
  environmentId: EnvironmentId,
  interactionId: FleetId,
  response: FleetOperationResponse,
  /**
   * Required to approve an ask-first change: the owner's approval of exactly this change, which
   * authorises the remaining steps. Ignored for other answers.
   */
  proof: Schema.optionalKey(OwnerProof),
});
export type FleetOperationRespondInput = typeof FleetOperationRespondInput.Type;

/** Binds an owner device's public key to the calling session, so its approvals verify. */
export const FleetApprovalKeyRegisterInput = Schema.Struct({ jwk: PublicJwk });
export type FleetApprovalKeyRegisterInput = typeof FleetApprovalKeyRegisterInput.Type;
export const FleetApprovalKeyRegisterResult = Schema.Struct({ keyId: FleetId });
export type FleetApprovalKeyRegisterResult = typeof FleetApprovalKeyRegisterResult.Type;

export const FleetRepairPrepareInput = Schema.Struct({
  descriptor: RepairDescriptor,
  scope: Schema.Literals(["fleet", "host"]),
});
export type FleetRepairPrepareInput = typeof FleetRepairPrepareInput.Type;

/** Where the repair thread runs: the installation's config repository, or a scratch project. */
export const FleetRepairProjectRef = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("config-repository"),
    environmentId: EnvironmentId,
    projectId: ProjectId,
  }),
  Schema.Struct({ kind: Schema.Literal("scratch"), environmentId: EnvironmentId }),
]);
export type FleetRepairProjectRef = typeof FleetRepairProjectRef.Type;

/** Launch with `orchestration.launchThread`, then `message.dispatch` with `outputSchema`. */
export const FleetRepairPrepareResult = Schema.Struct({
  prompt: Schema.String,
  context: OrchestrationMessageContext,
  suggestedModelSelection: Schema.NullOr(ModelSelection),
  projectRef: FleetRepairProjectRef,
  outputSchema: JsonObject,
});
export type FleetRepairPrepareResult = typeof FleetRepairPrepareResult.Type;

/**
 * Host to host, outside `/mcp` and every client route: a request is signed with the caller's
 * pinned host key (`t3-fleet-proof` header) and checked against current membership. An allowlist
 * of steps each recipient performs under its own authority. Shapes follow the trust design
 * (`streams/W1-trust-design.md`); W1 changes them through W0b if its review does.
 */
export const FleetProofHeaders = Schema.Struct({
  "t3-fleet-proof": Schema.optionalKey(Schema.String.check(Schema.isMaxLength(16_384))),
});

export const FleetHostRecordReadRequest = Schema.Struct({});

/** The owner-signed payload of an `OwnerProof` approval: one exact change and the hosts it is for. */
export const FleetApprovalStatement = Schema.Struct({
  v: Schema.Literal(1),
  id: FleetId,
  kind: FleetOperationKind,
  targets: Schema.Array(EnvironmentId).check(Schema.isMinLength(1), Schema.isMaxLength(128)),
  /** Seconds since the epoch. */
  iat: Schema.Int,
  /** Configuration kinds only, at most 7 days after `iat`. */
  exp: Schema.optionalKey(Schema.Int),
  /** The change itself; `body.kind` equals `kind`. */
  body: FleetOperationRequest,
});
export type FleetApprovalStatement = typeof FleetApprovalStatement.Type;

/** A member's proposal of a kind the owner set to `automatic`, carried under its request proof. */
export const FleetMemberProposal = Schema.Struct({
  ...FleetApprovalStatement.fields,
  proposedBy: Schema.Struct({
    environmentId: EnvironmentId,
    threadId: Schema.optionalKey(TrimmedNonEmptyString),
  }),
});
export type FleetMemberProposal = typeof FleetMemberProposal.Type;

/** An operation step for this host: an owner approval (with a sealed payload where the kind needs one), or a member's proposal. */
export const FleetOperationDeliverRequest = Schema.Union([
  Schema.Struct({
    approval: OwnerProof.fields.approval,
    envelope: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(65_536))),
  }),
  Schema.Struct({ proposal: FleetMemberProposal }),
]);
export type FleetOperationDeliverRequest = typeof FleetOperationDeliverRequest.Type;

/** A credential sealed to the recipient's `sealing` key. */
export const FleetCredentialOffer = Schema.Struct({
  credentialId: FleetId,
  envelope: Schema.String.check(Schema.isMaxLength(65_536)),
});
export type FleetCredentialOffer = typeof FleetCredentialOffer.Type;

export const FleetCredentialOfferResult = Schema.Struct({
  accepted: Schema.Boolean,
  reason: ForwardCompatibleOptional(FleetOperationHostReason),
});
export type FleetCredentialOfferResult = typeof FleetCredentialOfferResult.Type;

/** A member asks a brokered credential's custodian for a short-lived token. */
export const FleetCredentialBrokerRequest = Schema.Struct({
  credentialId: FleetId,
  instanceId: ProviderInstanceId,
  /** `unauthorized` when the provider just rejected the member's token, so the custodian refreshes. */
  reason: Schema.optionalKey(Schema.Literals(["initial", "unauthorized"])),
});
export type FleetCredentialBrokerRequest = typeof FleetCredentialBrokerRequest.Type;

export const FleetCredentialBrokerResult = Schema.Struct({
  /** The token, sealed to the caller's `sealing` key. Never a refresh token. */
  envelope: Schema.String.check(Schema.isMaxLength(65_536)),
  expiresAt: Schema.optionalKey(IsoDateTime),
});
export type FleetCredentialBrokerResult = typeof FleetCredentialBrokerResult.Type;

export const PairingOffer = Schema.Struct({
  environmentId: EnvironmentId,
  origin: TrimmedNonEmptyString,
  /** One-time pairing code. */
  credential: Schema.String.check(Schema.isMaxLength(4_096)),
  expiresAt: IsoDateTime,
});
export type PairingOffer = typeof PairingOffer.Type;

/** Safe text only: never a credential, a token or a command for the user to run. */
export class FleetError extends Schema.TaggedError<FleetError>()("FleetError", {
  reason: Schema.Literals(["unavailable", "not-found", "refused", "invalid", "failed"]),
  detail: Schema.String,
}) {
  override get message(): string {
    return this.detail;
  }
}

/** Scopes a session needs to start each kind, checked by every recipient as well. */
export const FLEET_OPERATION_REQUIRED_SCOPES: {
  readonly [Kind in FleetOperationKind]: ReadonlyArray<AuthEnvironmentScope>;
} = {
  "agent.enable": [AuthSettingsWriteScope, AuthProvidersManageScope],
  "agent.disable": [AuthSettingsWriteScope, AuthProvidersManageScope],
  "agent.configure": [AuthSettingsWriteScope, AuthProvidersManageScope],
  "route.setup": [AuthSettingsWriteScope, AuthProvidersManageScope],
  "settings.change": [AuthSettingsWriteScope, AuthProvidersManageScope],
  "credential.propagate": [AuthProvidersManageScope],
  "credential.rotate": [AuthProvidersManageScope],
  "config.change-request": [AuthEnvironmentMaintainScope, AuthAccessWriteScope],
  // A member receives the fleet's credentials, so adding one takes an owner-grade session.
  "host.add": AuthStandardClientScopes,
  "host.remove": [AuthEnvironmentMaintainScope, AuthAccessWriteScope],
  "policy.change": [AuthEnvironmentMaintainScope, AuthAccessWriteScope],
  "credential.revoke": [AuthProvidersManageScope],
};

const decodeServerSettingsPatch = Schema.decodeUnknownOption(ServerSettingsPatch);

/**
 * Scopes a session needs to approve `request`: its kind's, plus what its body needs, as the same
 * change on one host would (trust design 5.3). Client RPC checks and every recipient use this.
 */
export function fleetOperationRequiredScopes(
  request: FleetOperationRequest,
): ReadonlyArray<AuthEnvironmentScope> {
  const base = FLEET_OPERATION_REQUIRED_SCOPES[request.kind];
  if (request.kind !== "settings.change") return base;
  const patch = decodeServerSettingsPatch(request.patch);
  // A patch this build cannot read is approved only by a session that holds everything.
  const body = Option.isSome(patch)
    ? requiredScopesForServerSettingsPatch(patch.value)
    : AuthStandardClientScopes;
  return [
    ...new Set([
      ...base,
      ...body,
      ...(request.providerInstanceMutation === undefined ? [] : [AuthProvidersManageScope]),
    ]),
  ];
}

/** Owner identity adapter, named by the installation. The product default is a full-access session. */
export interface OwnerIdentity<Platform = unknown> {
  readonly kind: string;
  readonly signIn: (platform: Platform) => Effect.Effect<OwnerSession, FleetError>;
  readonly session: Stream.Stream<OwnerSession | null>;
  readonly proofFor: (audience: EnvironmentId) => Effect.Effect<OwnerProof, FleetError>;
}

/** Fleet directory adapter, named by the installation. The product default is a static list. */
export interface FleetDirectory {
  readonly kind: string;
  readonly members: Stream.Stream<ReadonlyArray<FleetMember>>;
  readonly publishHostRecord?: (record: FleetHostRecord) => Effect.Effect<void, FleetError>;
  readonly hostRecords?: Stream.Stream<ReadonlyArray<FleetHostRecord>>;
}

/** Host pairing adapter, named by the installation. The product default is an in-app pairing offer. */
export interface HostPairing {
  readonly kind: string;
  readonly requestPairing: (
    member: FleetMember,
    proof: OwnerProof,
  ) => Effect.Effect<PairingOffer, FleetError>;
}
