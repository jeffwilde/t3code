# Installations

An installation is how a fleet of hosts got its server, its provider CLIs and its clients: a
configuration repository rolled out by a deploy service, a package manager, an app store, or
the app installing things itself. The product never hard-codes one. It records **evidence**
about how it is installed, reads an optional **declaration** that the installation provides,
and leaves route-specific work to the installation's **skills**: agent instructions that the
in-app repair and setup agents load.

Without a declaration a host is app-owned: the app changes its own settings, and built-in
skills update what the app installed itself.

## Evidence

Each host reports facts, never a route name:

| Subject           | Facts                                                                                                                                                                                                                                                                     |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Server            | the executable's real path, the store prefix when it runs from a store, the service manager that runs it (`launchd`, `systemd-user`, the app's boot service, or the desktop app), the package manager or launcher that installed it, and whether the install is read-only |
| Each provider CLI | the manager that installed it (npm, pnpm, Homebrew, a store, the CLI's own updater, …), its path and package, beside its version advisory                                                                                                                                 |
| Clients           | reported by each client from its own install (installer package, store path)                                                                                                                                                                                              |

A skill reads these facts to decide what to do; the product does not.

## The declaration

The server reads `/etc/robocode/installation.json` on macOS and Linux. The path cannot be
changed by an environment variable, flag or setting: the server user controls all three, and
any user can create a new store path to point one at. Windows hosts read no declaration.

```json
{
  "schemaVersion": 1,
  "route": {
    "id": "example-config",
    "label": "Example configuration repository",
    "fleetWide": true
  },
  "configOwnership": "declared",
  "configRepository": { "kind": "git", "localPath": "/srv/example-config" },
  "changePolicy": {
    "push": "pull-request",
    "deploy": "ask",
    "perKind": { "provider.version": { "push": "merge", "deploy": "automatic" } }
  },
  "providers": [{ "driver": "codex", "declaredVersion": "0.1.0" }],
  "skills": [
    {
      "id": "example-provider-upgrade",
      "path": "skills/provider-upgrade/SKILL.md",
      "handles": ["provider.version"]
    }
  ]
}
```

- `route` names the installation in the app. It is a label, never a switch in product code.
- `configOwnership`: `declared` when an external system owns the hosts' configuration, so a
  change the app cannot write becomes a change request that a skill carries out; `app-owned`
  otherwise.
- `changePolicy`: how an agent's change reaches the fleet. `push` is `merge` (straight to the
  repository's main branch) or `pull-request` (the owner approves it in the app); `deploy` is
  `automatic` or `ask`. `perKind` overrides either for one kind of change. Without a
  declaration, or without this field, the app proposes and asks (`pull-request`, `ask`).
- `providers[].declaredVersion` is the version the installation wants, so the app can tell
  drift (installed differs from declared) from an available upgrade.
- `ownerIdentity`, `directory` and `pairing` each name an adapter `kind` and its `config`.
- `deploy.reportPath` and `deploy.approvalsDir` say where the installation's deploy service
  writes its report and reads ask-first approvals.
- `skills[].path` is relative to the folder `installation.json` was found in.

### Trust

Repair agents run as the server user. A declaration or skill that user could rewrite would let
an agent change its own change policy or instructions, so the server accepts them only when
the server user cannot change what they say:

- every directory on the path, every link on the way, and the file itself belong to root, and
  none is writable by the server user's groups or by others;
- that holds for each link's target too, which is how a store path qualifies;
- for a skill, it holds for every file and folder in the skill's folder (at most 256 entries,
  8 levels and 4 MiB).

The declaration and skills are re-read at most once a minute. A declaration that fails any
check, or does not decode, is ignored and the host record shows it as untrusted, with
no route. Nothing acts on that host's behalf until it is fixed: every repair is
diagnose-only. A server running as root, or on Windows, accepts no declaration.

## Skills

A skill is a folder with a `SKILL.md`, in the format provider CLIs already load. Its
frontmatter names its role and the kinds of change it handles:

```markdown
---
name: example-provider-upgrade
description: Bump a provider CLI in the example configuration repository and open the change.
metadata:
  t3-role: installation
  t3-handles: provider.version provider.compat
---
```

`handles` in `installation.json` is the index; `t3-handles` fills it for an entry that lists
none. The kinds are:

`provider.version`, `provider.missing`, `provider.auth`, `provider.compat`, `agent.enable`,
`agent.disable`, `agent.configure`, `route.setup`, `settings.change`, `server.version`,
`client.version`, `host.add`, `host.remove`.

For a kind, the app uses the installation's skills that handle it. On an app-owned host it
falls back to a built-in skill: update a provider CLI or the server through the package
manager its evidence names (never for a read-only or store install), or propose a settings
change. Otherwise the agent only diagnoses and reports in the app; it never guesses a route.

A skill ends at a branch, a patch or a proposed settings change. The server, not the agent,
pushes it with the owner's GitHub sign-in and deploys it under the change policy. Skills
never handle credentials.

The host record carries a content hash of each accepted skill's folder, so hosts running
different skill versions show up as drift.
