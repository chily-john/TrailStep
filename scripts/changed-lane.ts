// Changed-file development lane. Single-file and dependency-free because it
// runs before `pnpm install`; only `node:` builtins and no relative runtime
// imports. The lint mode passes only changed existing files to Biome and
// tolerates diffs made entirely of files Biome does not process.
//
// Base selection and changed-file collection live here so later modes
// (typecheck, test:fast, arch) reuse one base-resolution rule instead of
// reimplementing it.

import { spawnSync } from "node:child_process";
import { existsSync, statSync } from "node:fs";
import { join } from "node:path";

const BASE_FLAG = "--base";
const BASE_ENV = "TRAILSTEP_CHANGED_BASE";
const GITHUB_BASE_ENV = "GITHUB_BASE_REF";
const BIOME_BIN_ENV = "TRAILSTEP_CHANGED_BIOME_BIN";

const HELP = `Usage: node scripts/changed-lane.ts <mode> [--base <ref>] [--help]

Modes:
  lint    Run Biome on files changed since the merge-base with the base ref.

Base selection (first set wins):
  --base <ref>              explicit ref argument
  ${BASE_ENV}    environment ref
  ${GITHUB_BASE_ENV}           environment ref (GitHub pull requests)

The base ref is resolved to a commit and the lane diffs HEAD from
\`git merge-base HEAD <base>\`. Locally it also includes staged, unstaged and
untracked files. No base ref is assumed or hardcoded; when no base can be
resolved or no merge-base exists the lane exits non-zero and lists the refs
it tried. Deleted files are omitted and only existing files reach Biome.
Files Biome ignores or does not recognize (docs, shell scripts, changesets)
do not fail the lane; a diff containing only those exits 0.

Test seam:
  ${BIOME_BIN_ENV}  executable used instead of repo-local
                                   \`node_modules/.bin/biome\` or \`biome\` from PATH
`;

interface ParsedArguments {
  readonly help: boolean;
  readonly mode?: string;
  readonly base?: string;
}

interface BaseChoice {
  readonly ref: string;
  readonly source: string;
}

interface MergeBaseLookup {
  readonly ok: boolean;
  readonly commit?: string;
  readonly tried: readonly string[];
}

interface ChangedFilesResult {
  readonly ok: boolean;
  readonly root?: string;
  readonly mergeBase?: string;
  readonly files?: readonly string[];
  readonly error?: string;
}

function parseArguments(argv: readonly string[]): ParsedArguments {
  let help = false;
  let mode: string | undefined;
  let base: string | undefined;

  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index] ?? "";

    if (argument === "--help" || argument === "-h") {
      help = true;
      continue;
    }
    if (argument === "--") {
      continue;
    }
    if (argument === BASE_FLAG) {
      const value = argv[index + 1];
      if (value === undefined || value.startsWith("-")) {
        throw new Error(`${BASE_FLAG} requires a ref value`);
      }
      base = value;
      index += 1;
      continue;
    }
    if (argument.startsWith(`${BASE_FLAG}=`)) {
      const value = argument.slice(BASE_FLAG.length + 1);
      if (value.length === 0) {
        throw new Error(`${BASE_FLAG} requires a ref value`);
      }
      base = value;
      continue;
    }
    if (argument.startsWith("-")) {
      throw new Error(`unknown option ${JSON.stringify(argument)}`);
    }
    if (mode !== undefined) {
      throw new Error(`unexpected positional argument ${JSON.stringify(argument)}`);
    }
    mode = argument;
  }

  return { help, mode, base };
}

function selectBase(parsed: ParsedArguments, env: NodeJS.ProcessEnv): BaseChoice | undefined {
  if (parsed.base !== undefined && parsed.base.trim().length > 0) {
    return { ref: parsed.base.trim(), source: BASE_FLAG };
  }
  for (const name of [BASE_ENV, GITHUB_BASE_ENV]) {
    const value = env[name]?.trim();
    if (value !== undefined && value.length > 0) {
      return { ref: value, source: name };
    }
  }
  return undefined;
}

/** The supplied ref plus its remote-tracking spelling, never a hardcoded branch. */
function refCandidates(ref: string): string[] {
  const candidates = [ref];
  const branch = ref.startsWith("refs/heads/") ? ref.slice("refs/heads/".length) : ref;

  if (!branch.startsWith("refs/") && !branch.startsWith("origin/")) {
    candidates.push(`origin/${branch}`);
  }

  return candidates;
}

function gitText(cwd: string, args: readonly string[]) {
  return spawnSync("git", args, { cwd, encoding: "utf8" });
}

function resolveMergeBase(cwd: string, base: BaseChoice): MergeBaseLookup {
  const tried: string[] = [];

  for (const candidate of refCandidates(base.ref)) {
    const resolved = gitText(cwd, ["rev-parse", "--verify", "--quiet", `${candidate}^{commit}`]);
    const commit = resolved.stdout?.trim() ?? "";

    if (resolved.status !== 0 || commit.length === 0) {
      tried.push(`${candidate} (ref not found)`);
      continue;
    }

    const mergeBase = gitText(cwd, ["merge-base", "HEAD", commit]);
    const baseCommit = mergeBase.stdout?.trim() ?? "";

    if (mergeBase.status === 0 && baseCommit.length > 0) {
      return { ok: true, commit: baseCommit, tried };
    }

    tried.push(`${candidate} (no merge base with HEAD)`);
  }

  return { ok: false, tried };
}

function nullSeparated(output: string | undefined): string[] {
  return (output ?? "").split("\u0000").filter((entry) => entry.length > 0);
}

function runGitList(cwd: string, args: readonly string[]): string[] | string {
  const result = gitText(cwd, args);

  if (result.status !== 0) {
    return result.stderr.trim() || `git ${args.join(" ")} failed`;
  }

  return nullSeparated(result.stdout);
}

function isExistingFile(root: string, relativePath: string): boolean {
  try {
    return existsSync(join(root, relativePath)) && statSync(join(root, relativePath)).isFile();
  } catch {
    return false;
  }
}

function collectChangedFiles(cwd: string, base: BaseChoice): ChangedFilesResult {
  const rootResult = gitText(cwd, ["rev-parse", "--show-toplevel"]);
  const root = rootResult.stdout?.trim() ?? "";

  if (rootResult.status !== 0 || root.length === 0) {
    return {
      ok: false,
      error: `changed-lane: ${cwd} is not inside a git repository`,
    };
  }

  const mergeBase = resolveMergeBase(root, base);

  if (!mergeBase.ok || mergeBase.commit === undefined) {
    return {
      ok: false,
      error:
        `changed-lane: could not resolve a merge base for HEAD against base ${JSON.stringify(base.ref)} ` +
        `(from ${base.source}). Tried refs: ${mergeBase.tried.join(", ")}`,
    };
  }

  const committed = runGitList(root, [
    "diff",
    "--name-only",
    "-z",
    "--diff-filter=ACMR",
    mergeBase.commit,
    "HEAD",
    "--",
  ]);
  if (typeof committed === "string") {
    return { ok: false, error: `changed-lane: git diff failed: ${committed}` };
  }

  const local = runGitList(root, ["diff", "--name-only", "-z", "--diff-filter=ACMR", "HEAD", "--"]);
  if (typeof local === "string") {
    return { ok: false, error: `changed-lane: git diff failed: ${local}` };
  }

  const untracked = runGitList(root, ["ls-files", "--others", "--exclude-standard", "-z", "--"]);
  if (typeof untracked === "string") {
    return { ok: false, error: `changed-lane: git ls-files failed: ${untracked}` };
  }

  const files = [...new Set([...committed, ...local, ...untracked])]
    .filter((file) => isExistingFile(root, file))
    .sort();

  return { ok: true, root, mergeBase: mergeBase.commit, files };
}

function resolveBiomeBinary(root: string, env: NodeJS.ProcessEnv): string {
  const override = env[BIOME_BIN_ENV]?.trim();
  if (override !== undefined && override.length > 0) {
    return override;
  }
  const local = join(
    root,
    "node_modules",
    ".bin",
    process.platform === "win32" ? "biome.cmd" : "biome",
  );
  return existsSync(local) ? local : "biome";
}

function runLint(cwd: string, base: BaseChoice, env: NodeJS.ProcessEnv): number {
  const changed = collectChangedFiles(cwd, base);

  if (!changed.ok || changed.root === undefined || changed.files === undefined) {
    process.stderr.write(`${changed.error ?? "changed-lane: could not collect changed files"}\n`);
    return 2;
  }

  const files = changed.files;
  const mergeBase = (changed.mergeBase ?? "").slice(0, 12);

  if (files.length === 0) {
    process.stdout.write(
      `changed-lane lint: no changed files relative to base ${base.ref} ` +
        `(merge-base ${mergeBase}); skipping biome\n`,
    );
    return 0;
  }

  const binary = resolveBiomeBinary(changed.root, env);
  const result = spawnSync(binary, ["check", "--no-errors-on-unmatched", ...files], {
    cwd: changed.root,
    stdio: "inherit",
  });

  if (result.error !== undefined) {
    process.stderr.write(
      `changed-lane: failed to run biome binary ${JSON.stringify(binary)}: ${result.error.message}\n`,
    );
    return 127;
  }

  return result.status ?? 1;
}

const MODE_RUNNERS: Readonly<
  Record<string, (cwd: string, base: BaseChoice, env: NodeJS.ProcessEnv) => number>
> = {
  lint: runLint,
};

function main(argv: readonly string[], env: NodeJS.ProcessEnv, cwd: string): number {
  let parsed: ParsedArguments;

  try {
    parsed = parseArguments(argv);
  } catch (error) {
    process.stderr.write(
      `changed-lane: ${error instanceof Error ? error.message : String(error)}\n\n${HELP}`,
    );
    return 2;
  }

  if (parsed.help) {
    process.stdout.write(HELP);
    return 0;
  }

  if (parsed.mode === undefined) {
    process.stderr.write(`changed-lane: a mode is required\n\n${HELP}`);
    return 2;
  }

  const runner = MODE_RUNNERS[parsed.mode];
  if (runner === undefined) {
    process.stderr.write(
      `changed-lane: unknown mode ${JSON.stringify(parsed.mode)} (known: ${Object.keys(MODE_RUNNERS).join(", ")})\n\n${HELP}`,
    );
    return 2;
  }

  const base = selectBase(parsed, env);
  if (base === undefined) {
    process.stderr.write(
      "changed-lane: no base ref provided. Pass --base <ref> or set " +
        `${BASE_ENV} / ${GITHUB_BASE_ENV}; tried: ${BASE_FLAG}, ${BASE_ENV}, ${GITHUB_BASE_ENV}\n`,
    );
    return 2;
  }

  return runner(cwd, base, env);
}

process.exitCode = main(process.argv.slice(2), process.env, process.cwd());
