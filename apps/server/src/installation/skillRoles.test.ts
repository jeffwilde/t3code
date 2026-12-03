import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";

import { RepairKind } from "@t3tools/contracts";

import {
  BUILTIN_SKILLS,
  emptySkillIndex,
  indexInstallationSkills,
  parseSkillFrontmatter,
  selectSkills,
  type SkillIndex,
} from "./skillRoles.ts";
import { EXAMPLE_DECLARATION, writeExampleInstallation } from "./testing/exampleInstallation.ts";
import type { PathTrustPolicy } from "./trustedPath.ts";

const selectionsFor = (input: Omit<Parameters<typeof selectSkills>[0], "kind">) =>
  Object.fromEntries(
    RepairKind.literals.map((kind) => {
      const selection = selectSkills({ ...input, kind });
      return [
        kind,
        selection.source === "diagnose-only"
          ? "diagnose-only"
          : `${selection.source}:${selection.skills.map((skill) => skill.id).join(",")}`,
      ];
    }),
  );

it.layer(NodeServices.layer)("installation skill index", (it) => {
  const fixture = Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const root = yield* fs.realPath(yield* fs.makeTempDirectoryScoped());
    yield* fs.chmod(root, 0o755);
    const owner = Option.getOrThrow((yield* fs.stat(root)).uid);
    const policy: PathTrustPolicy = {
      serverUid: owner + 1,
      serverGids: [],
      ownerUids: [owner],
      checkAccess: false,
      trustedRoot: root,
    };
    yield* writeExampleInstallation(root);
    return { root, policy, fs, path: yield* Path.Path };
  });

  it("reads the role and handled kinds from SKILL.md frontmatter", () => {
    expect(
      parseSkillFrontmatter(
        "---\nname: upgrade\ndescription: Bump it.\nmetadata:\n  t3-role: installation\n  t3-handles: provider.version, host.add future.kind\n---\n# Upgrade\n",
      ),
    ).toEqual({
      name: "upgrade",
      description: "Bump it.",
      role: "installation",
      handles: ["provider.version", "host.add"],
      unknownHandles: ["future.kind"],
    });
    expect(
      parseSkillFrontmatter("---\nname: agents\nmetadata:\n  t3-handles: [agent.enable]\n---\n")
        ?.handles,
    ).toEqual(["agent.enable"]);
    expect(parseSkillFrontmatter("# No frontmatter")).toBeUndefined();
    expect(BUILTIN_SKILLS.every((skill) => skill.handles.length > 0)).toBe(true);
  });

  it.effect("indexes a trusted installation's skills with a hash over each folder", () =>
    Effect.gen(function* () {
      const { root, policy, fs, path } = yield* fixture;
      const index = yield* indexInstallationSkills(EXAMPLE_DECLARATION.skills, root, policy);
      expect(index.rejected).toEqual([]);
      expect(index.skills.map((skill) => [skill.id, skill.handles])).toEqual(
        EXAMPLE_DECLARATION.skills.map((skill) => [skill.id, skill.handles]),
      );
      const before = index.skills[0]?.hash;
      expect(before).toMatch(/^sha256:[0-9a-f]{64}$/);

      // A changed reference is drift, not only a changed SKILL.md.
      yield* fs.writeFileString(path.join(root, "skills/provider/references/notes.md"), "edited\n");
      const after = yield* indexInstallationSkills(EXAMPLE_DECLARATION.skills, root, policy);
      expect(after.skills[0]?.hash).not.toBe(before);

      yield* fs.chmod(path.join(root, "skills/agents/references"), 0o777);
      const writable = yield* indexInstallationSkills(EXAMPLE_DECLARATION.skills, root, policy);
      expect(writable.rejected).toEqual([
        {
          id: "example-agents",
          reason: "writable-by-server",
          at: path.join(root, "skills/agents/references"),
        },
      ]);
    }),
  );

  it.effect(
    "matches every repair kind to an installation skill, a built-in skill or diagnose-only",
    () =>
      Effect.gen(function* () {
        const { root, policy } = yield* fixture;
        const index: SkillIndex = yield* indexInstallationSkills(
          EXAMPLE_DECLARATION.skills,
          root,
          policy,
        );

        expect(selectionsFor({ index, configOwnership: "declared" })).toEqual({
          "provider.version": "installation:example-provider",
          "provider.missing": "installation:example-provider",
          "provider.auth": "diagnose-only",
          "provider.compat": "installation:example-provider",
          "agent.enable": "installation:example-agents",
          "agent.disable": "installation:example-agents",
          "agent.configure": "installation:example-agents",
          "route.setup": "diagnose-only",
          "settings.change": "installation:example-agents",
          "server.version": "installation:example-hosts",
          "client.version": "installation:example-client",
          "host.add": "installation:example-hosts",
          "host.remove": "installation:example-hosts",
        });

        expect(selectionsFor({ index: emptySkillIndex, configOwnership: "app-owned" })).toEqual({
          "provider.version": "builtin:t3-update-provider-cli",
          "provider.missing": "diagnose-only",
          "provider.auth": "diagnose-only",
          "provider.compat": "builtin:t3-update-provider-cli",
          "agent.enable": "builtin:t3-propose-settings-change",
          "agent.disable": "builtin:t3-propose-settings-change",
          "agent.configure": "builtin:t3-propose-settings-change",
          "route.setup": "diagnose-only",
          "settings.change": "builtin:t3-propose-settings-change",
          "server.version": "builtin:t3-update-server",
          "client.version": "diagnose-only",
          "host.add": "diagnose-only",
          "host.remove": "diagnose-only",
        });

        // The product never updates an install it cannot write, nor acts for a rejected declaration.
        const storeEvidence = {
          executableRealPath: "/nix/store/abc-codex/bin/codex",
          storePrefix: "/nix/store",
          readOnly: true,
        };
        const fixed = selectionsFor({
          index: emptySkillIndex,
          configOwnership: "app-owned",
          evidence: storeEvidence,
        });
        expect([
          fixed["provider.version"],
          fixed["server.version"],
          fixed["settings.change"],
        ]).toEqual(["diagnose-only", "diagnose-only", "builtin:t3-propose-settings-change"]);
        expect(
          new Set(
            Object.values(selectionsFor({ index: emptySkillIndex, configOwnership: undefined })),
          ),
        ).toEqual(new Set(["diagnose-only"]));
      }),
  );
});
