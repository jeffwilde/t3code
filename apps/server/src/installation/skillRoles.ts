// @effect-diagnostics-next-line nodeBuiltinImport:off -- Built-in skill hashes are computed at module load, outside Effect.
import * as NodeCrypto from "node:crypto";

import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import { parse as parseYamlDocument } from "yaml";

import { RepairKind, type ConfigOwnership, type InstallationSkillRef } from "@t3tools/contracts";

import { BUILTIN_SKILL_DOCUMENTS } from "./builtinSkills.ts";
import { checkTrustedTree, type PathDistrustReason, type PathTrustPolicy } from "./trustedPath.ts";

const isRepairKind = Schema.is(RepairKind);

const FRONTMATTER = /^﻿?---[ \t]*\r?\n([\s\S]*?)\r?\n(?:---|\.\.\.)[ \t]*(?:\r?\n|$)/;
const MAX_SKILL_BYTES = 4 * 1024 * 1024;

export interface SkillFrontmatter {
  readonly name?: string;
  readonly description?: string;
  readonly role?: string;
  readonly handles: ReadonlyArray<RepairKind>;
  /** Kinds from a newer vocabulary; kept so drift between releases stays visible. */
  readonly unknownHandles: ReadonlyArray<string>;
}

const text = (value: unknown) =>
  typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;

const words = (value: unknown): ReadonlyArray<string> =>
  typeof value === "string"
    ? value.split(/[\s,]+/).filter((word) => word.length > 0)
    : Array.isArray(value)
      ? value.flatMap((item) => (typeof item === "string" ? words(item) : []))
      : [];

/** Reads `metadata: { t3-role, t3-handles }`; handles may be a list or a spaced string. */
export function parseSkillFrontmatter(contents: string): SkillFrontmatter | undefined {
  const match = FRONTMATTER.exec(contents);
  if (!match) return undefined;
  let parsed: unknown;
  try {
    parsed = parseYamlDocument(match[1] ?? "");
  } catch {
    return undefined;
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return undefined;
  const record = parsed as Record<string, unknown>;
  const metadata =
    typeof record.metadata === "object" &&
    record.metadata !== null &&
    !Array.isArray(record.metadata)
      ? (record.metadata as Record<string, unknown>)
      : {};
  const handles = words(metadata["t3-handles"]);
  const name = text(record.name);
  const description = text(record.description);
  const role = text(metadata["t3-role"]);
  return {
    ...(name ? { name } : {}),
    ...(description ? { description } : {}),
    ...(role ? { role } : {}),
    handles: [...new Set(handles.filter(isRepairKind))],
    unknownHandles: [...new Set(handles.filter((handle) => !isRepairKind(handle)))],
  };
}

export interface IndexedSkill {
  readonly id: string;
  readonly source: "installation" | "builtin";
  readonly name: string;
  readonly description?: string;
  readonly role?: string;
  readonly handles: ReadonlyArray<RepairKind>;
  /** Over the whole skill folder for installation skills, so a changed reference is drift too. */
  readonly hash: string;
  /** Embedded in a repair packet when the chosen provider cannot load the skill by name. */
  readonly body: string;
  readonly directory?: string;
  /** A built-in that changes an install cannot act on a read-only or store install. */
  readonly changesInstall?: boolean;
}

export type SkillRejectionReason =
  | PathDistrustReason
  | "too-large"
  | "unreadable"
  | "no-frontmatter"
  | "duplicate-id";

export interface RejectedSkill {
  readonly id: string;
  readonly reason: SkillRejectionReason;
  readonly at?: string;
}

export interface SkillIndex {
  readonly skills: ReadonlyArray<IndexedSkill>;
  readonly rejected: ReadonlyArray<RejectedSkill>;
}

export const emptySkillIndex: SkillIndex = { skills: [], rejected: [] };

const sha256 = (data: Uint8Array | string) =>
  NodeCrypto.createHash("sha256").update(data).digest("hex");

/**
 * Indexes the skills a trusted declaration names. Relative paths resolve against the folder
 * the declaration was found in, so an installation can ship both side by side.
 */
export const indexInstallationSkills = Effect.fn("installation.indexInstallationSkills")(function* (
  refs: ReadonlyArray<InstallationSkillRef>,
  declarationDirectory: string,
  policy: PathTrustPolicy,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const skills: Array<IndexedSkill> = [];
  const rejected: Array<RejectedSkill> = [];
  for (const ref of refs) {
    if (skills.some((skill) => skill.id === ref.id) || rejected.some((r) => r.id === ref.id)) {
      rejected.push({ id: ref.id, reason: "duplicate-id" });
      continue;
    }
    const skillPath = path.resolve(declarationDirectory, ref.path);
    const tree = yield* checkTrustedTree(path.dirname(skillPath), policy);
    if (!tree.trusted) {
      rejected.push({ id: ref.id, reason: tree.reason, at: tree.at });
      continue;
    }
    const skillFile = tree.files.find((file) => file.relativePath === path.basename(skillPath));
    if (!skillFile) {
      rejected.push({ id: ref.id, reason: "missing", at: skillPath });
      continue;
    }
    let total = 0;
    const digest = NodeCrypto.createHash("sha256");
    let body: string | undefined;
    let failure: SkillRejectionReason | undefined;
    for (const file of tree.files) {
      const bytes = yield* fs.readFile(file.realPath).pipe(Effect.option);
      if (Option.isNone(bytes)) {
        failure = "unreadable";
        break;
      }
      total += bytes.value.byteLength;
      if (total > MAX_SKILL_BYTES) {
        failure = "too-large";
        break;
      }
      digest.update(`${file.relativePath}\0${sha256(bytes.value)}\n`);
      if (file === skillFile) body = new TextDecoder().decode(bytes.value);
    }
    if (failure || body === undefined) {
      rejected.push({ id: ref.id, reason: failure ?? "unreadable", at: skillPath });
      continue;
    }
    const frontmatter = parseSkillFrontmatter(body);
    if (!frontmatter) {
      rejected.push({ id: ref.id, reason: "no-frontmatter", at: skillPath });
      continue;
    }
    skills.push({
      id: ref.id,
      source: "installation",
      name: frontmatter.name ?? ref.id,
      ...(frontmatter.description ? { description: frontmatter.description } : {}),
      ...(frontmatter.role ? { role: frontmatter.role } : {}),
      // The declaration is the index; frontmatter handles only fill a ref that names none.
      handles: ref.handles.length > 0 ? ref.handles : frontmatter.handles,
      hash: `sha256:${digest.digest("hex")}`,
      body,
      directory: tree.realPath,
    });
  }
  return { skills, rejected } satisfies SkillIndex;
});

export const BUILTIN_SKILLS: ReadonlyArray<IndexedSkill> = BUILTIN_SKILL_DOCUMENTS.map(
  (document) => {
    const frontmatter = parseSkillFrontmatter(document.body);
    if (!frontmatter?.name) throw new Error(`Built-in skill ${document.id} has no frontmatter.`);
    return {
      id: document.id,
      source: "builtin",
      name: frontmatter.name,
      ...(frontmatter.description ? { description: frontmatter.description } : {}),
      ...(frontmatter.role ? { role: frontmatter.role } : {}),
      handles: frontmatter.handles,
      hash: `sha256:${sha256(document.body)}`,
      body: document.body,
      changesInstall: document.changesInstall,
    } satisfies IndexedSkill;
  },
);

export type SkillSelection =
  | { readonly source: "installation" | "builtin"; readonly skills: ReadonlyArray<IndexedSkill> }
  | { readonly source: "diagnose-only" };

/**
 * Installation skills first; built-ins only where the product owns the install (it never
 * guesses another route); otherwise the agent diagnoses and reports in the app.
 */
export function selectSkills(input: {
  readonly kind: RepairKind;
  readonly index: SkillIndex;
  /** Undefined when a declaration exists but was rejected: then nothing may act. */
  readonly configOwnership: ConfigOwnership | undefined;
  /** The subject's install evidence, server or provider CLI. */
  readonly evidence?: { readonly readOnly?: boolean; readonly storePrefix?: string } | undefined;
}): SkillSelection {
  const installation = input.index.skills.filter(
    (skill) => skill.source === "installation" && skill.handles.includes(input.kind),
  );
  if (installation.length > 0) return { source: "installation", skills: installation };
  if (input.configOwnership !== "app-owned") return { source: "diagnose-only" };
  const fixedInstall =
    input.evidence !== undefined &&
    (input.evidence.readOnly === true || input.evidence.storePrefix !== undefined);
  const builtin = BUILTIN_SKILLS.filter(
    (skill) => skill.handles.includes(input.kind) && !(skill.changesInstall && fixedInstall),
  );
  return builtin.length > 0 ? { source: "builtin", skills: builtin } : { source: "diagnose-only" };
}
