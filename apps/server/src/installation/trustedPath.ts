import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";

import * as HostProcess from "@t3tools/shared/HostProcess";

/**
 * Whom installation files must be safe from. Repair agents run as the server user, so a
 * declaration or skill that user could rewrite would let an agent widen its own authority.
 */
export interface PathTrustPolicy {
  /** Undefined where the platform has no uid (Windows): nothing can be verified there. */
  readonly serverUid: number | undefined;
  readonly serverGids: ReadonlyArray<number>;
  /** Every directory, link target and file on the path must belong to one of these (root). */
  readonly ownerUids: ReadonlyArray<number>;
  /** Also ask the OS, which sees ACLs; meaningful only inside the server process itself. */
  readonly checkAccess: boolean;
  /** Tests only: this directory and its ancestors count as checked. */
  readonly trustedRoot?: string | undefined;
}

export type PathDistrustReason =
  | "unverifiable-platform"
  | "server-is-owner"
  | "missing"
  | "wrong-owner"
  | "writable-by-server"
  | "wrong-type"
  | "too-many-links"
  | "too-large";

export type PathTrust =
  | { readonly trusted: true; readonly realPath: string }
  | { readonly trusted: false; readonly reason: PathDistrustReason; readonly at: string };

export interface TrustedFile {
  /** Relative to the tree's root with `/` separators, as skill hashes record it. */
  readonly relativePath: string;
  readonly realPath: string;
}

export type TreeTrust =
  | {
      readonly trusted: true;
      readonly realPath: string;
      readonly files: ReadonlyArray<TrustedFile>;
    }
  | { readonly trusted: false; readonly reason: PathDistrustReason; readonly at: string };

const MAX_LINK_HOPS = 40;
const MAX_TREE_ENTRIES = 256;
const MAX_TREE_DEPTH = 8;

export const serverPathTrustPolicy = Effect.gen(function* () {
  const serverUid = yield* HostProcess.UserId;
  return {
    serverUid,
    serverGids: process.getgroups?.() ?? [],
    ownerUids: [0],
    checkAccess: true,
  } satisfies PathTrustPolicy;
});

const distrust = (reason: PathDistrustReason, at: string) =>
  ({ trusted: false, reason, at }) as const;

/**
 * Walks `target` from the root one component at a time, following each link, so every
 * directory that decides what the path names is checked and not only the final file: a
 * directory the server user could write would let it swap in another file, including a
 * store path, which any user can create.
 */
export const checkTrustedPath = Effect.fn("installation.checkTrustedPath")(function* (
  target: string,
  expected: "File" | "Directory",
  policy: PathTrustPolicy,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  if (policy.serverUid === undefined) return distrust("unverifiable-platform", target);
  if (policy.ownerUids.includes(policy.serverUid)) return distrust("server-is-owner", target);
  const trustedRoot = policy.trustedRoot;
  const assumed = (at: string) =>
    trustedRoot !== undefined &&
    (at === trustedRoot || trustedRoot.startsWith(at.endsWith(path.sep) ? at : `${at}${path.sep}`));

  const check = Effect.fnUntraced(function* (at: string, info: FileSystem.File.Info) {
    if (assumed(at)) return undefined;
    const uid = Option.getOrUndefined(info.uid);
    if (uid === undefined || !policy.ownerUids.includes(uid)) return distrust("wrong-owner", at);
    const gid = Option.getOrUndefined(info.gid);
    const groupWritable =
      (info.mode & 0o020) !== 0 && gid !== undefined && policy.serverGids.includes(gid);
    if ((info.mode & 0o002) !== 0 || groupWritable) return distrust("writable-by-server", at);
    if (policy.checkAccess) {
      const writable = yield* fs.access(at, { writable: true }).pipe(
        Effect.as(true),
        Effect.orElseSucceed(() => false),
      );
      if (writable) return distrust("writable-by-server", at);
    }
    return undefined;
  });

  const absolute = path.resolve(target);
  const root = path.parse(absolute).root;
  const rootInfo = yield* fs.lstat(root).pipe(Effect.option);
  if (Option.isNone(rootInfo)) return distrust("missing", root);
  const rootProblem = yield* check(root, rootInfo.value);
  if (rootProblem) return rootProblem;

  const components = (value: string) => value.split(/[/\\]+/).filter((part) => part.length > 0);
  let pending = components(path.relative(root, absolute));
  let current = root;
  let currentInfo = rootInfo.value;
  let hops = 0;
  while (pending.length > 0) {
    const [name = ".", ...rest] = pending;
    pending = rest;
    if (name === ".") continue;
    if (name === "..") {
      current = path.dirname(current);
      continue;
    }
    if (currentInfo.type !== "Directory") return distrust("wrong-type", current);
    const next = path.join(current, name);
    const info = yield* fs.lstat(next).pipe(Effect.option);
    if (Option.isNone(info)) return distrust("missing", next);
    if (info.value.type === "SymbolicLink") {
      // The link sits in `current`, already checked, so only a trusted owner placed it.
      hops += 1;
      if (hops > MAX_LINK_HOPS) return distrust("too-many-links", next);
      const link = yield* fs.readLink(next).pipe(Effect.option);
      if (Option.isNone(link)) return distrust("missing", next);
      if (path.isAbsolute(link.value)) {
        current = path.parse(link.value).root;
        currentInfo = rootInfo.value;
      }
      pending = [...components(link.value), ...pending];
      continue;
    }
    const problem = yield* check(next, info.value);
    if (problem) return problem;
    current = next;
    currentInfo = info.value;
  }
  if (currentInfo.type !== expected) return distrust("wrong-type", current);
  return { trusted: true, realPath: current } satisfies PathTrust;
});

/**
 * A skill is its whole folder: references and scripts it sends the agent to must be as safe
 * from the server user as its SKILL.md, or rewriting one would rewrite the skill.
 */
export const checkTrustedTree = Effect.fn("installation.checkTrustedTree")(function* (
  root: string,
  policy: PathTrustPolicy,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const rootTrust = yield* checkTrustedPath(root, "Directory", policy);
  if (!rootTrust.trusted) return rootTrust satisfies TreeTrust;

  const files: Array<TrustedFile> = [];
  const visited = new Set([rootTrust.realPath]);
  let entries = 0;
  const walk = Effect.fnUntraced(function* (
    directory: string,
    relative: string,
    depth: number,
  ): Effect.fn.Return<TreeTrust | undefined, never, FileSystem.FileSystem | Path.Path> {
    if (depth > MAX_TREE_DEPTH) return distrust("too-large", directory);
    const names = yield* fs.readDirectory(directory).pipe(Effect.option);
    if (Option.isNone(names)) return distrust("missing", directory);
    for (const name of names.value.toSorted()) {
      entries += 1;
      if (entries > MAX_TREE_ENTRIES) return distrust("too-large", directory);
      const entry = path.join(directory, name);
      const entryRelative = relative === "" ? name : `${relative}/${name}`;
      const target = yield* fs.stat(entry).pipe(Effect.option);
      if (Option.isNone(target)) return distrust("missing", entry);
      const kind = target.value.type;
      if (kind !== "File" && kind !== "Directory") return distrust("wrong-type", entry);
      // Checked from the root again, which also covers links that leave the folder.
      const trust = yield* checkTrustedPath(entry, kind, policy);
      if (!trust.trusted) return trust;
      if (kind === "File") {
        files.push({ relativePath: entryRelative, realPath: trust.realPath });
        continue;
      }
      if (visited.has(trust.realPath)) continue;
      visited.add(trust.realPath);
      const nested = yield* walk(trust.realPath, entryRelative, depth + 1);
      if (nested) return nested;
    }
    return undefined;
  });
  const failure = yield* walk(rootTrust.realPath, "", 0);
  if (failure) return failure;
  return { trusted: true, realPath: rootTrust.realPath, files } satisfies TreeTrust;
});
