/**
 * Translatable copies of the English labels in `@t3tools/contracts` helpers. Same ids, same
 * English; apps call these instead of the contracts helpers so the text follows the UI language.
 */
import {
  type BrowserImportFailureReason,
  type CredentialScope,
  type FleetOperationHostPhase,
  type FleetOperationHostReason,
  type FleetOperationKind,
  type FleetOperationPhase,
  type ProviderBurnRouteSetupState,
  type RepairAction,
  type RepairKind,
  isRuntimeModeAbove,
  managedCapabilityDenial as contractsManagedCapabilityDenial,
  managedUpdatesDenial as contractsManagedUpdatesDenial,
  type ManagedPolicySummary,
  type ProjectCloneSnapshot,
  type ProjectCloneStage,
  type ProviderRuntimeModeLimit,
  RUN_STOPPED_BY_PROVIDER_REASON,
  RUN_STOPPED_BY_USER_REASON,
  type RuntimeMode,
  type WorktreeSetupStageId,
  worktreeSetupStageLabel as contractsWorktreeSetupStageLabel,
} from "@t3tools/contracts";
import type { IdleCompactionMode } from "@t3tools/contracts/settings";
import { mFallback, msg, type Msg } from "gt-i18n";
import type { M } from "gt-i18n";

// Contracts decides each stage's English label; this table only makes that text translatable.
const WORKTREE_SETUP_STAGE_LABELS: Readonly<Record<string, string>> = {
  "Fetch base branch": msg("Fetch base branch"),
  "Check out files": msg("Check out files"),
  "Init submodules": msg("Init submodules"),
  "Run setup script": msg("Run setup script"),
  "Start agent": msg("Start agent"),
};

/** @public */
export function worktreeSetupStageLabel(id: WorktreeSetupStageId, resolve: M = mFallback): string {
  const english = contractsWorktreeSetupStageLabel(id);
  return resolve(WORKTREE_SETUP_STAGE_LABELS[english] ?? english);
}

// Other stop reasons are an agent's own words and show as written.
const RUN_STOP_REASON_LABELS: Readonly<Record<string, string>> = {
  [RUN_STOPPED_BY_USER_REASON]: msg("Stopped by user"),
  [RUN_STOPPED_BY_PROVIDER_REASON]: msg("Stopped by the provider"),
};

export function runStopReasonLabel(reason: string, resolve: M = mFallback): string {
  const label = RUN_STOP_REASON_LABELS[reason];
  return label === undefined ? reason : resolve(label);
}

const PROJECT_CLONE_STAGE_LABELS: Record<ProjectCloneStage, string | Msg> = {
  connecting: msg({ context: "git clone stage" })`Connecting`,
  counting: msg("Counting objects"),
  receiving: msg("Receiving objects"),
  resolving: msg("Resolving deltas"),
  checkout: msg("Checking out files"),
};

/** @public */
export function projectCloneStageLabel(stage: ProjectCloneStage, resolve: M = mFallback): string {
  return resolve(PROJECT_CLONE_STAGE_LABELS[stage]);
}

/** @public */
export function projectCloneProgressSummary(
  snapshot: Pick<ProjectCloneSnapshot, "stage" | "percent" | "detail" | "stalled">,
  resolve: M = mFallback,
): string {
  const parts = [projectCloneStageLabel(snapshot.stage, resolve)];
  if (snapshot.percent !== null) parts.push(`${snapshot.percent}%`);
  // The detail carries git's last transfer speed, which a stall makes a lie.
  if (snapshot.stalled) parts.push(resolve(msg({ context: "git clone progress" })`Stalled`));
  else if (snapshot.detail) parts.push(snapshot.detail);
  return parts.join(" · ");
}

/** @public */
export function managedUpdatesMessage(organization: string, resolve: M = mFallback): string {
  return resolve(msg`${{ organization }} manages T3 Code updates.`);
}

/** @public */
export function managedNightlyDeniedMessage(organization: string, resolve: M = mFallback): string {
  return resolve(
    msg`${{ organization }} manages T3 Code updates. Only stable releases can be installed.`,
  );
}

/** @public */
export function managedUpdatesDenial(
  summary: ManagedPolicySummary | undefined,
  resolve: M = mFallback,
): string | undefined {
  return summary !== undefined && contractsManagedUpdatesDenial(summary) !== undefined
    ? managedUpdatesMessage(summary.organization, resolve)
    : undefined;
}

/** @public */
export function managedRuntimeModeCeilingMessage(
  organization: string,
  ceiling: RuntimeMode,
  resolve: M = mFallback,
): string {
  switch (ceiling) {
    case "approval-required":
      return resolve(msg`${{ organization }} limits threads to Supervised.`);
    case "auto-accept-edits":
      return resolve(msg`${{ organization }} limits threads to Auto-accept edits.`);
    case "auto":
      return resolve(msg`${{ organization }} limits threads to Auto.`);
    case "full-access":
      return resolve(msg`${{ organization }} limits threads to Full access.`);
  }
}

/** @public */
export function managedRuntimeModeDenial(
  summary: ManagedPolicySummary | undefined,
  mode: RuntimeMode,
  resolve: M = mFallback,
): string | undefined {
  const ceiling = summary?.limits?.maxRuntimeMode;
  return summary !== undefined && ceiling !== undefined && isRuntimeModeAbove(mode, ceiling)
    ? managedRuntimeModeCeilingMessage(summary.organization, ceiling, resolve)
    : undefined;
}

/** Why a provider cannot run `mode` in the current folder, or undefined when it can. */
export function providerRuntimeModeLimitMessage(
  limits: ReadonlyArray<ProviderRuntimeModeLimit> | undefined,
  mode: RuntimeMode,
  resolve: M = mFallback,
): string | undefined {
  const limit = limits?.find((candidate) => candidate.mode === mode);
  if (limit === undefined) return undefined;
  // Only Claude's auto mode reports limits today.
  switch (limit.reason) {
    case "managed-settings":
      return resolve(msg("Your organization's Claude settings turn auto mode off."));
    case "user-settings":
      return resolve(msg("Your Claude settings turn auto mode off."));
    case "project-settings":
      return resolve(msg("This project's Claude settings turn auto mode off."));
    case "settings":
      return resolve(msg("Claude's settings turn auto mode off."));
  }
}

export type ManagedCapability =
  | "remoteClients"
  | "connect"
  | "webhookTasks"
  | "browserCookieImport"
  | "previewTunnel"
  | "worktreeLayoutCommands";

function managedCapabilityDeniedMessage(
  organization: string,
  capability: ManagedCapability,
  resolve: M,
): string {
  switch (capability) {
    case "remoteClients":
      return resolve(
        msg`${{ organization }}'s policy does not allow connecting from other devices.`,
      );
    case "connect":
      return resolve(msg`${{ organization }}'s policy does not allow T3 Connect.`);
    case "webhookTasks":
      return resolve(msg`${{ organization }}'s policy does not allow webhook tasks.`);
    case "browserCookieImport":
      return resolve(msg`${{ organization }}'s policy does not allow importing browser cookies.`);
    case "previewTunnel":
      return resolve(
        msg`${{ organization }}'s policy does not allow opening this machine's local servers on other devices.`,
      );
    case "worktreeLayoutCommands":
      return resolve(
        msg`${{ organization }}'s policy does not allow project worktree layout commands.`,
      );
  }
}

/** @public */
export function managedCapabilityDenial(
  summary: ManagedPolicySummary | undefined,
  capability: ManagedCapability,
  resolve: M = mFallback,
): string | undefined {
  return summary !== undefined &&
    contractsManagedCapabilityDenial(summary, capability) !== undefined
    ? managedCapabilityDeniedMessage(summary.organization, capability, resolve)
    : undefined;
}

const IDLE_COMPACTION_MODE_LABELS: Record<IdleCompactionMode | "default", string | Msg> = {
  default: msg("Use default"),
  onReturn: msg("When you return"),
  beforeCacheExpires: msg("Before the cache expires (beta)"),
  off: msg({ context: "idle compaction mode" })`Never`,
};

/** @public Labels for `IDLE_COMPACTION_MODES` values, plus the per-instance "default". */
export function idleCompactionModeLabel(
  mode: IdleCompactionMode | "default",
  resolve: M = mFallback,
): string {
  return resolve(IDLE_COMPACTION_MODE_LABELS[mode]);
}

const BROWSER_IMPORT_FAILURE_MESSAGES: Record<BrowserImportFailureReason, string> = {
  notInstalled: msg("Not installed on this machine."),
  needsKeychainApproval: msg("Needs Keychain access to read its cookies."),
  keychainItemMissing: msg(
    "No encryption key in your Keychain. Sign in to that browser once, then retry.",
  ),
  needsFullDiskAccess: msg(
    "Give T3 Code Full Disk Access in System Settings → Privacy & Security, then retry.",
  ),
  browserRunning: msg("Quit the browser first so its cookie database can be read."),
  unsupportedPlatform: msg("Importing from this browser isn't possible on this platform."),
  keychainUnavailable: msg(
    "The system keyring could not be accessed. Make sure your desktop keyring is running and unlocked, then retry.",
  ),
  unknownSource: msg("That browser is no longer available to import from."),
  unknownSourceProfile: msg("That browser profile no longer exists."),
  sessionUnavailable: msg("The target profile could not be opened."),
  profileNotSaved: msg(
    "The cookies were imported, but the new profile couldn't be saved. Try again.",
  ),
  profileLimitReached: msg(
    "You've reached the profile limit. Delete a profile or import into an existing one.",
  ),
  readFailed: msg("The browser's cookie database could not be read."),
};

/** @public `BROWSER_IMPORT_FAILURE_COPY[reason]`, translated. */
export function browserImportFailureMessage(
  reason: BrowserImportFailureReason,
  resolve: M = mFallback,
): string {
  return resolve(BROWSER_IMPORT_FAILURE_MESSAGES[reason]);
}

// The server's source-control discovery hints, in the same English; commands and URLs stay as is.
const INSTALL_HINTS = [
  msg`Install Git from ${{ url: "https://git-scm.com/downloads" }} or with your package manager.`,
  msg`Install Jujutsu with ${{ command: "`brew install jj`" }} or from ${{ url: "https://github.com/jj-vcs/jj" }}.`,
  msg`Install the GitHub command-line tool (${{ cli: "`gh`" }}) via ${{ url: "https://cli.github.com/" }} or your package manager (for example ${{ command: "`brew install gh`" }}).`,
  msg`Install the GitLab command-line tool (${{ cli: "`glab`" }}) from ${{ url: "https://gitlab.com/gitlab-org/cli" }} or your package manager (for example ${{ command: "`brew install glab`" }}).`,
  msg`Install the Azure command-line tools (${{ cli: "`az`" }}), then enable Azure DevOps support with ${{ command: "`az extension add --name azure-devops`" }}.`,
  msg("Add a Bitbucket token in Settings → Source control & issues."),
  msg`Install the Origin CLI with ${{ install: "`curl -fsSL https://downloads.cursor.com/origin/install.sh | sh`" }}, then run ${{ login: "`origin auth login`" }}.`,
  msg`Install ${{ fj: "`fj`" }} 0.6 or later from ${{ fjUrl: "https://codeberg.org/forgejo-contrib/forgejo-cli" }} and run ${{ fjLogin: "`fj --host <server-url> auth add-token`" }}, or install ${{ gt: "`gt`" }} 2.0 or later from ${{ gtUrl: "https://gitea.com/gitea/cli" }} and run ${{ gtLogin: "`gt auth login --host <server-url>`" }} for each Forgejo or Gitea server.`,
  msg`Install the GitCafe CLI with ${{ install: "`bun install -g @gitcafe/cli`" }}, then run ${{ login: "`cafe auth login --host https://git.cafe/api`" }}, save a token in Settings, or set ${{ variable: "CAFE_TOKEN" }} on the server.`,
  msg`Install the TanStack Source CLI with ${{ install: "`curl -fsSL https://source.tanstack.com/install | sh`" }}, then run ${{ login: "`src auth login --web --hostname source.tanstack.com`" }}, save a token in Settings, or set ${{ variable: "SRC_TOKEN" }} on the server.`,
];

/** @public A source-control `installHint`, translated when it is one of the server's fixed hints. */
export function sourceControlInstallHintText(hint: string, resolve: M = mFallback): string {
  const known = INSTALL_HINTS.find((entry) => mFallback(entry) === hint);
  return known === undefined ? hint : resolve(known);
}

const CREDENTIAL_SCOPE_LABELS: Record<CredentialScope, string> = {
  "fleet-replicable": msg("Shared with every host"),
  "fleet-brokered": msg("Lent to every host by one host"),
  "per-host": msg("Signed in on each host"),
};

/** @public How a sign-in's credential reaches the fleet. */
export function credentialScopeLabel(scope: CredentialScope, resolve: M = mFallback): string {
  return resolve(CREDENTIAL_SCOPE_LABELS[scope]);
}

const BURN_ROUTE_SETUP_LABELS: Record<ProviderBurnRouteSetupState, string | Msg> = {
  ready: msg({ context: "usage route" })`Ready`,
  "needs-setup": msg({ context: "usage route" })`Needs setup`,
  unavailable: msg({ context: "usage route" })`Unavailable`,
  unreported: msg({ context: "usage route" })`Not reported`,
};

/** @public A burn route's setup state. */
export function burnRouteSetupLabel(
  state: ProviderBurnRouteSetupState,
  resolve: M = mFallback,
): string {
  return resolve(BURN_ROUTE_SETUP_LABELS[state]);
}

const FLEET_OPERATION_KIND_LABELS: Record<FleetOperationKind, string> = {
  "agent.enable": msg("Turn on an agent"),
  "agent.disable": msg("Turn off an agent"),
  "agent.configure": msg("Change an agent"),
  "settings.change": msg("Change settings"),
  "route.setup": msg("Set up a usage route"),
  "credential.propagate": msg("Share a sign-in"),
  "credential.rotate": msg("Replace a shared sign-in"),
  "signin.walkthrough": msg("Sign in on each host"),
  "config.change-request": msg("Propose a configuration change"),
  "host.add": msg("Add a host"),
  "host.remove": msg("Remove a host"),
  "policy.change": msg("Change how changes reach the fleet"),
  "credential.revoke": msg("Revoke a shared sign-in"),
};

/** @public What a fleet operation does. */
export function fleetOperationKindLabel(kind: FleetOperationKind, resolve: M = mFallback): string {
  return resolve(FLEET_OPERATION_KIND_LABELS[kind]);
}

const FLEET_OPERATION_PHASE_LABELS: Record<
  FleetOperationPhase | FleetOperationHostPhase,
  string | Msg
> = {
  pending: msg({ context: "fleet operation" })`Waiting`,
  running: msg({ context: "fleet operation" })`In progress`,
  succeeded: msg({ context: "fleet operation" })`Done`,
  partial: msg({ context: "fleet operation" })`Done on some hosts`,
  failed: msg({ context: "fleet operation" })`Failed`,
  cancelled: msg({ context: "fleet operation" })`Cancelled`,
  skipped: msg({ context: "fleet operation" })`Skipped`,
  "needs-user": msg({ context: "fleet operation" })`Needs you`,
};

/** @public A fleet operation's phase, or one host row's. */
export function fleetOperationPhaseLabel(
  phase: FleetOperationPhase | FleetOperationHostPhase,
  resolve: M = mFallback,
): string {
  return resolve(FLEET_OPERATION_PHASE_LABELS[phase]);
}

const FLEET_HOST_REASON_LABELS: Record<FleetOperationHostReason, string> = {
  "unknown-approver": msg("This host does not know the device that approved the change."),
  "insufficient-scope": msg("This device is not allowed to make that change on this host."),
  expired: msg("The approval expired before this host acted on it."),
  superseded: msg("A newer change replaced this one."),
  "identity-changed": msg("This host's identity changed since it was added."),
  "credential-locked-by-policy": msg(
    "This host's configuration does not allow sharing this sign-in.",
  ),
};

/** @public Why a host refused or stopped its step. */
export function fleetHostReasonLabel(
  reason: FleetOperationHostReason,
  resolve: M = mFallback,
): string {
  return resolve(FLEET_HOST_REASON_LABELS[reason]);
}

const REPAIR_KIND_LABELS: Record<RepairKind, string> = {
  "provider.version": msg("The agent needs a different version"),
  "provider.missing": msg("The agent is not installed"),
  "provider.auth": msg("The agent needs a sign-in"),
  "provider.compat": msg("The agent's install cannot reach the version needed"),
  "agent.enable": msg("The agent could not be turned on"),
  "agent.disable": msg("The agent could not be turned off"),
  "agent.configure": msg("The agent's settings could not be changed"),
  "route.setup": msg("The usage route could not be set up"),
  "settings.change": msg("The settings could not be changed"),
  "server.version": msg("The host needs a different version"),
  "client.version": msg("This app needs a different version"),
  "host.add": msg("The host could not be added"),
  "host.remove": msg("The host could not be removed"),
};

/** @public The problem a repair descriptor describes. */
export function repairKindLabel(kind: RepairKind, resolve: M = mFallback): string {
  return resolve(REPAIR_KIND_LABELS[kind]);
}

const REPAIR_ACTION_LABELS: Record<RepairAction, string | Msg> = {
  "fix-with-agent": msg("Fix with an agent"),
  "sign-in": msg({ context: "repair action" })`Sign in`,
  retry: msg({ context: "repair action" })`Retry`,
  "update-client": msg("Update this app"),
};

/** @public A repair button. */
export function repairActionLabel(action: RepairAction, resolve: M = mFallback): string {
  return resolve(REPAIR_ACTION_LABELS[action]);
}
