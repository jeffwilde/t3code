#!/usr/bin/env node
// @effect-diagnostics nodeBuiltinImport:off globalConsole:off - A one-shot check; synchronous Node APIs keep it small.
// Fails when a fleet workstream's branch touches a path it does not own.
//
//   node tools/fleet/check-ownership.ts <stream> [--base <sha>] [--head <ref>]
//
// Reads tools/fleet/OWNERS.tsv from the repository root: `glob<TAB>stream`, streams in lower case,
// explicit exceptions before globs, first match wins. The changed paths are those of
// `git diff --name-only <base>...HEAD` (the base defaults to
// `git merge-base HEAD jeffwilde/robocode-fleet-base`), plus uncommitted and untracked files, so
// it also works before a commit. With `--head <ref>` (the integrator checking a stream branch
// before merging it) the changed paths are those of `<base>...<ref>` only.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

const BASE_BRANCH = "jeffwilde/robocode-fleet-base";

const git = (cwd: string, args: ReadonlyArray<string>): string => {
  const result = NodeChildProcess.spawnSync("git", args, { cwd, encoding: "utf8" });
  if (result.status !== 0) throw new Error(`git ${args.join(" ")} failed: ${result.stderr.trim()}`);
  return result.stdout;
};

const lines = (text: string) =>
  text
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0);

// `**` spans directories, `*` and `?` stay within one, `{a,b}` is an alternation.
const globToRegExp = (glob: string): RegExp => {
  let source = "";
  let depth = 0;
  for (let index = 0; index < glob.length; index++) {
    const char = glob[index]!;
    if (char === "*" && glob[index + 1] === "*") {
      const slash = glob[index + 2] === "/";
      source += slash ? "(?:.*/)?" : ".*";
      index += slash ? 2 : 1;
    } else if (char === "*") source += "[^/]*";
    else if (char === "?") source += "[^/]";
    else if (char === "{") {
      depth += 1;
      source += "(?:";
    } else if (char === "}" && depth > 0) {
      depth -= 1;
      source += ")";
    } else if (char === "," && depth > 0) source += "|";
    else source += char.replace(/[.+^$()|[\]\\{}]/g, "\\$&");
  }
  return new RegExp(`^${source}$`);
};

const main = (argv: ReadonlyArray<string>): number => {
  const [stream, ...options] = argv;
  if (stream === undefined || stream.startsWith("-")) {
    console.error(
      "Usage: node tools/fleet/check-ownership.ts <stream> [--base <sha>] [--head <ref>]",
    );
    return 2;
  }
  const root = git(process.cwd(), ["rev-parse", "--show-toplevel"]).trim();
  const rules = NodeFS.readFileSync(NodePath.join(root, "tools/fleet/OWNERS.tsv"), "utf8")
    .split("\n")
    .flatMap((raw, lineIndex) => {
      const line = raw.trimEnd();
      if (line.length === 0 || line.startsWith("#")) return [];
      const [glob, owner, ...rest] = line.split("\t");
      if (
        glob === undefined ||
        owner === undefined ||
        rest.length > 0 ||
        owner !== owner.toLowerCase()
      ) {
        throw new Error(
          `OWNERS.tsv line ${lineIndex + 1} is not \`glob<TAB>stream\` in lower case.`,
        );
      }
      return [{ owner, pattern: globToRegExp(glob) }];
    });

  const option = (name: string) => {
    const index = options.indexOf(name);
    return index >= 0 ? options[index + 1] : undefined;
  };
  const head = option("--head");
  const base = option("--base") ?? git(root, ["merge-base", head ?? "HEAD", BASE_BRANCH]).trim();
  const changed = new Set(
    head === undefined
      ? [
          ...lines(git(root, ["diff", "--name-only", `${base}...HEAD`])),
          ...lines(git(root, ["diff", "--name-only", "HEAD"])),
          ...lines(git(root, ["ls-files", "--others", "--exclude-standard"])),
        ]
      : lines(git(root, ["diff", "--name-only", `${base}...${head}`])),
  );
  const foreign = [...changed]
    .toSorted()
    .map((path) => ({ path, owner: rules.find((rule) => rule.pattern.test(path))?.owner }))
    .filter((entry) => entry.owner !== stream.toLowerCase());

  if (foreign.length === 0) {
    console.log(
      `ok: ${changed.size} changed path(s) since ${base.slice(0, 10)}, all owned by ${stream}.`,
    );
    return 0;
  }
  console.error(`${stream} changed paths it does not own (since ${base.slice(0, 10)}):`);
  for (const { path, owner } of foreign) console.error(`  ${path}  (owner: ${owner ?? "none"})`);
  console.error("Send the owner a change request instead (HANDOFF section 6).");
  return 1;
};

process.exitCode = main(process.argv.slice(2));
