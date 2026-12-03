import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import { InstallationDeclaration } from "@t3tools/contracts";

/**
 * A declared installation whose skills cover every repair kind except sign-in and route
 * setup, which the app handles itself. Names are neutral: the product knows no route.
 */
export const EXAMPLE_DECLARATION = {
  schemaVersion: 1,
  route: { id: "example-config", label: "Example configuration repository", fleetWide: true },
  configOwnership: "declared",
  configRepository: { kind: "git", localPath: "/srv/example-config" },
  ownerIdentity: { kind: "example-identity", config: {} },
  directory: { kind: "static", config: {} },
  pairing: { kind: "pairing-offer", config: {} },
  changePolicy: {
    push: "pull-request",
    deploy: "ask",
    perKind: { "provider.version": { push: "merge", deploy: "automatic" } },
  },
  providers: [{ driver: "codex", declaredVersion: "0.1.0" }],
  skills: [
    {
      id: "example-provider",
      path: "skills/provider/SKILL.md",
      handles: ["provider.version", "provider.missing", "provider.compat"],
    },
    {
      id: "example-agents",
      path: "skills/agents/SKILL.md",
      handles: ["agent.enable", "agent.disable", "agent.configure", "settings.change"],
    },
    {
      id: "example-hosts",
      path: "skills/hosts/SKILL.md",
      handles: ["host.add", "host.remove", "server.version"],
    },
    { id: "example-client", path: "skills/client/SKILL.md", handles: ["client.version"] },
  ],
} as const;

const encodeDeclaration = Schema.encodeUnknownSync(Schema.fromJsonString(InstallationDeclaration));

const skillDocument = (id: string, handles: ReadonlyArray<string>) =>
  [
    "---",
    `name: ${id}`,
    "description: Example installation skill used by tests.",
    "metadata:",
    "  t3-role: installation",
    `  t3-handles: ${handles.join(" ")}`,
    "---",
    "",
    `# ${id}`,
    "",
    "Make the change on a branch of the configuration repository and stop there.",
    "",
  ].join("\n");

/** Writes the declaration and its skills with modes only their owner can change. */
export const writeExampleInstallation = Effect.fn("testing.writeExampleInstallation")(function* (
  directory: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const write = Effect.fnUntraced(function* (relative: string, contents: string) {
    const target = path.join(directory, relative);
    yield* fs.makeDirectory(path.dirname(target), { recursive: true });
    yield* fs.writeFileString(target, contents);
    yield* fs.chmod(target, 0o644);
  });
  yield* write("installation.json", encodeDeclaration(EXAMPLE_DECLARATION));
  for (const skill of EXAMPLE_DECLARATION.skills) {
    yield* write(skill.path, skillDocument(skill.id, skill.handles));
    yield* write(
      path.join(path.dirname(skill.path), "references/notes.md"),
      `Notes for ${skill.id}.\n`,
    );
  }
  return path.join(directory, "installation.json");
});
