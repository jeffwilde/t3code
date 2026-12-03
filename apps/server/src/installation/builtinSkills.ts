/**
 * Generic skills for installs the product owns itself (no installation declaration, or one
 * that declares `configOwnership: "app-owned"`). They never name an installation route.
 */
export interface BuiltinSkillDocument {
  readonly id: string;
  readonly body: string;
  readonly changesInstall: boolean;
}

const UPDATE_PROVIDER_CLI = `---
name: t3-update-provider-cli
description: Update or pin a provider CLI on a host whose install the app owns, using only the package manager the install evidence names, then confirm the version.
metadata:
  t3-role: builtin
  t3-handles: provider.version provider.compat
---

# Update a provider CLI the app owns

The repair packet names the host, the provider, its installed and wanted versions, and the
install evidence: the executable's real path, the package manager that owns it, and whether
the install is read-only.

1. Read the evidence first. If the install is read-only, lives in a store, or names no package
   manager, stop: report the facts as your diagnosis. Never pick another way to install it.
2. Update through that package manager only, for the same install: for npm, the same global
   prefix; for any other manager, the same install location. Install the wanted version when the packet names one,
   otherwise the latest. Never use sudo or change the package manager's configuration.
3. Run the provider's own version command and confirm it reports the version you installed.
4. Submit the result in the packet's output schema with the version you observed.

Never sign in, read or move credentials, or change settings. If a step fails, stop and submit
what you saw; do not retry with a different tool.
`;

const SERVER_UPDATE = `---
name: t3-update-server
description: Update the server on a host whose install the app owns, through the package manager or runtime launcher the server's install evidence names, then restart it through its service manager.
metadata:
  t3-role: builtin
  t3-handles: server.version
---

# Update a server the app owns

The repair packet carries the server's install evidence: its executable's real path, the
package manager or launcher that installed it, the service manager that runs it, and whether
the install is read-only.

1. If the install is read-only or lives in a store, stop and report the facts as your diagnosis.
2. Update through what the evidence names, for the same install: the npm global prefix the
   executable lives under, or the launcher's own update command. Install the version the
   packet names.
3. Restart the server through the service manager the evidence names. Your own thread runs on
   a server and resumes after a restart; do not repeat a step you cannot confirm.
4. Confirm the server reports the new version, then submit the result in the packet's output
   schema.

Never use sudo, edit service definitions, or touch credentials.
`;

const SETTINGS_CHANGE = `---
name: t3-propose-settings-change
description: Turn a requested agent or settings change on a host whose configuration the app owns into a proposed settings mutation for the server to apply.
metadata:
  t3-role: builtin
  t3-handles: settings.change agent.enable agent.disable agent.configure
---

# Propose a settings change the app owns

The server applies settings changes itself, under the installation's change policy, after
the owner approves them where the policy asks. Your job is to work out the exact mutation.

1. Read the request and the current settings facts in the repair packet.
2. Express the smallest change that does what was asked: which provider instance to add,
   enable, disable or reconfigure, and which settings keys change, with their new values.
3. Leave out every secret. A credential is set up through the provider's sign-in, never
   through settings you propose.
4. Submit the mutation in the packet's output schema. Do not edit settings files yourself.
`;

export const BUILTIN_SKILL_DOCUMENTS: ReadonlyArray<BuiltinSkillDocument> = [
  { id: "t3-update-provider-cli", body: UPDATE_PROVIDER_CLI, changesInstall: true },
  { id: "t3-update-server", body: SERVER_UPDATE, changesInstall: true },
  { id: "t3-propose-settings-change", body: SETTINGS_CHANGE, changesInstall: false },
];
