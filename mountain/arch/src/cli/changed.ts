/**
 * The `--changed` seam: which files a working tree or branch touches, and their diagnostics.
 *
 * The git subprocess is injectable so the CLI tests never mutate the repo. Base
 * selection is explicit `--base`, then `TRAILSTEP_CHANGED_BASE`, then
 * `GITHUB_BASE_REF`, then (clean tree only) the tracked upstream/default
 * branch. Every path resolves a merge base; no merge base is a hard error, never
 * an implicit HEAD-only diff. A dirty tree keeps uncommitted work alongside the
 * base diff. The rule is documented in `help.ts` and asserted here.
 */

import { spawnSync } from "node:child_process";
import path from "node:path";
import {
  type ArchManifest,
  type ArchRegistry,
  type ArchTree,
  type CoverageExemption,
  coverageExemptionProblem,
  DEFAULT_UNCLASSIFIED_SOURCE_EXTENSIONS,
  matchesAnyGlob,
  sourceOutOfScopeProblem,
  treeExcludeGlobs,
  treeManifest,
} from "@mountain/policy";
import type { GitResult, GitRunner } from "./checks/checks.js";

/** Spawns git with NUL-safe, argument-array (never shell) invocation. */
export function createGitRunner(cwd: string): GitRunner {
  return (args) => {
    const result = spawnSync("git", [...args], {
      cwd,
      encoding: "utf8",
      maxBuffer: 32 * 1024 * 1024,
    });
    return {
      ok: result.status === 0,
      stdout: result.stdout ?? "",
      stderr: result.stderr ?? "",
    };
  };
}

export interface ChangedFiles {
  /** Human label for the diff base, printed by `--changed`. */
  readonly base: string;
  readonly dirty: boolean;
  /**
   * Touched source files, sorted and unique (deleted excluded). TypeScript plus
   * any component extension a tree declares, so a component edit is analyzed.
   */
  readonly touched: readonly string[];
  /** Deleted paths, excluded from the check: a deleted file cannot violate. */
  readonly deleted: readonly string[];
  /** Changed paths excluded as non-source. */
  readonly nonSource: readonly string[];
}

interface ParsedNameStatus {
  readonly changed: readonly string[];
  readonly deleted: readonly string[];
}

const SOURCE_SUFFIXES = [".ts", ".tsx", ".mts", ".cts"] as const;

/**
 * True for TypeScript source, any declared component or path-only adapter
 * extension, and recognized non-TS source candidates. A candidate extension is
 * touched source so unclassified files fail closed as coverage issues instead
 * of being silently dropped; docs, JSON, config, shell files and undeclared
 * component suffixes stay non-source.
 */
export function isSourceFile(filePath: string, extraSuffixes: readonly string[] = []): boolean {
  return (
    SOURCE_SUFFIXES.some((suffix) => filePath.endsWith(suffix)) ||
    DEFAULT_UNCLASSIFIED_SOURCE_EXTENSIONS.some((suffix) => filePath.endsWith(suffix)) ||
    extraSuffixes.some((suffix) => filePath.endsWith(suffix))
  );
}

function requireGit(result: GitResult, command: string): string {
  if (!result.ok) {
    throw new Error(`${command} failed: ${result.stderr.trim() || "git exited non-zero"}`);
  }
  return result.stdout;
}

function splitNul(output: string): string[] {
  return output.split("\0").filter((entry) => entry !== "");
}

/**
 * Parses `git diff --name-status -z`: `status\0path\0`, where a rename/copy
 * carries both paths (`R100\0old\0new\0`). Deletions are returned separately.
 */
export function parseNameStatus(output: string): ParsedNameStatus {
  const tokens = splitNul(output);
  const changed: string[] = [];
  const deleted: string[] = [];

  for (let index = 0; index < tokens.length; ) {
    const status = tokens[index] ?? "";
    index += 1;
    if (status === "") {
      continue;
    }
    if (status.startsWith("R") || status.startsWith("C")) {
      index += 1; // the old path; a rename is one touched new path
      const nextPath = tokens[index] ?? "";
      index += 1;
      if (nextPath !== "") {
        changed.push(nextPath);
      }
      continue;
    }
    const filePath = tokens[index] ?? "";
    index += 1;
    if (filePath === "") {
      continue;
    }
    if (status.startsWith("D")) {
      deleted.push(filePath);
    } else {
      changed.push(filePath);
    }
  }

  return { changed, deleted };
}

interface DiffSelection {
  readonly base: string;
  readonly diffs: readonly (readonly string[])[];
  readonly includeUntracked: boolean;
}

interface BaseChoice {
  readonly ref: string;
  readonly source: string;
}

const CHANGED_BASE_ENV = "TRAILSTEP_CHANGED_BASE";
const GITHUB_BASE_ENV = "GITHUB_BASE_REF";

export interface ListChangedFilesOptions {
  /**
   * Explicit diff base, resolved to a merge base against HEAD. `null` or absent
   * falls through to the environment base refs and then the local default.
   */
  readonly base?: string | null;
  /**
   * Environment base refs consulted when `base` is absent: `TRAILSTEP_CHANGED_BASE`
   * then `GITHUB_BASE_REF`. Passed by the CLI from `defaultDeps`; defaults empty
   * so programmatic callers stay deterministic.
   */
  readonly env?: Readonly<Record<string, string | undefined>>;
  /**
   * Extra source suffixes: the component and path-only extensions the registry
   * declares. Absent keeps the historical TypeScript-only classification, so a
   * caller that has no registry (a unit test, a fixture) cannot widen by mistake.
   */
  readonly sourceExtensions?: readonly string[];
}

function selectBase(options: ListChangedFilesOptions): BaseChoice | null {
  const explicit = options.base?.trim();
  if (explicit !== undefined && explicit.length > 0) {
    return { ref: explicit, source: "--base" };
  }
  const env = options.env ?? {};
  for (const source of [CHANGED_BASE_ENV, GITHUB_BASE_ENV]) {
    const value = env[source]?.trim();
    if (value !== undefined && value.length > 0) {
      return { ref: value, source };
    }
  }
  return null;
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

function resolveCommit(git: GitRunner, candidate: string): string | null {
  const verify = git(["rev-parse", "--verify", "--quiet", `${candidate}^{commit}`]);
  if (!verify.ok) {
    return null;
  }
  const sha = verify.stdout.trim();
  return sha === "" ? null : sha;
}

function mergeBaseFor(git: GitRunner, candidate: string): string | null {
  const mergeBase = git(["merge-base", "HEAD", candidate]);
  if (!mergeBase.ok) {
    return null;
  }
  const sha = mergeBase.stdout.trim();
  return sha === "" ? null : sha;
}

function committedDiffArgs(mergeBase: string): readonly string[] {
  return ["diff", "--name-status", "-z", `${mergeBase}...HEAD`, "--"];
}

function workingTreeDiffArgs(): readonly string[] {
  return ["diff", "--name-status", "-z", "HEAD", "--"];
}

/**
 * Explicit/environment base selection: resolve the ref (mapping branch names to
 * `origin/<ref>` when needed), verify a merge base, and diff that merge base
 * against HEAD. A dirty tree also includes staged, unstaged and untracked
 * changes, so local uncommitted work is never hidden by an explicit base.
 * Throws instead of guessing; an unresolvable ref or missing merge base is
 * never a HEAD-only fallback.
 */
function explicitSelection(git: GitRunner, base: BaseChoice, dirty: boolean): DiffSelection {
  const candidates = refCandidates(base.ref);
  const tried: string[] = [];
  let resolvedAny = false;

  for (const candidate of candidates) {
    const commit = resolveCommit(git, candidate);
    if (commit === null) {
      tried.push(`${candidate} (ref not found)`);
      continue;
    }
    resolvedAny = true;
    const sha = mergeBaseFor(git, candidate);
    if (sha === null) {
      tried.push(`${candidate} (no merge base with HEAD)`);
      continue;
    }
    const diffs = [committedDiffArgs(sha)];
    if (dirty) {
      diffs.push(workingTreeDiffArgs());
    }
    return {
      base: `merge-base HEAD ${candidate} (${sha.slice(0, 12)})${dirty ? " + dirty working tree" : ""}`,
      diffs,
      includeUntracked: dirty,
    };
  }

  const label = base.source === "--base" ? `--base "${base.ref}"` : `${base.source}="${base.ref}"`;
  const reason = resolvedAny ? "has no merge base with HEAD" : "does not resolve to a commit";
  throw new Error(`${label} ${reason} (tried ${tried.join(", ")}); refusing a HEAD-only diff.`);
}

function cleanSelection(git: GitRunner): DiffSelection {
  const upstream = git(["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{upstream}"]);
  const candidates = [
    upstream.ok ? upstream.stdout.trim() : "",
    "origin/main",
    "main",
    "origin/master",
    "master",
  ];
  const tried: string[] = [];

  for (const candidate of candidates) {
    if (candidate === "") {
      continue;
    }
    const commit = resolveCommit(git, candidate);
    if (commit === null) {
      tried.push(`${candidate} (ref not found)`);
      continue;
    }
    const mergeBase = mergeBaseFor(git, candidate);
    if (mergeBase === null) {
      tried.push(`${candidate} (no merge base with HEAD)`);
      continue;
    }
    return {
      base: `merge-base HEAD ${candidate} (${mergeBase.slice(0, 12)})`,
      diffs: [committedDiffArgs(mergeBase)],
      includeUntracked: false,
    };
  }

  throw new Error(
    `no merge base could be resolved for HEAD (tried ${tried.join(", ")}); refusing a HEAD-only diff.`,
  );
}

function dirtySelection(): DiffSelection {
  return {
    base: "HEAD (dirty working tree)",
    diffs: [workingTreeDiffArgs()],
    includeUntracked: true,
  };
}

/**
 * Lists the touched source files and names the base.
 *
 * Base precedence is `options.base`, `TRAILSTEP_CHANGED_BASE`,
 * `GITHUB_BASE_REF`. With a base, the ref is resolved (also as `origin/<ref>`)
 * and merged with HEAD, then that merge base is diffed against HEAD; an
 * unresolvable ref or missing merge base throws rather than falling back to
 * HEAD. A dirty tree still includes staged, unstaged and untracked changes, and
 * explicit `--base HEAD` is the supported push-to-main no-op.
 *
 * Without any base, a dirty tree compares against HEAD plus untracked files; a
 * clean tree compares against the merge base with the tracked upstream or a
 * conventional default branch, and fails closed when no merge base exists.
 */
export function listChangedFiles(
  repoRoot: string,
  git: GitRunner = createGitRunner(repoRoot),
  options: ListChangedFilesOptions = {},
): ChangedFiles {
  const status = requireGit(
    git(["status", "--porcelain=v1", "-z", "--untracked-files=normal"]),
    "git status",
  );
  const dirty = status.length > 0;
  const base = selectBase(options);
  const selection =
    base !== null
      ? explicitSelection(git, base, dirty)
      : dirty
        ? dirtySelection()
        : cleanSelection(git);
  const changed: string[] = [];
  const deleted: string[] = [];

  for (const args of selection.diffs) {
    const parsed = parseNameStatus(requireGit(git(args), "git diff"));
    changed.push(...parsed.changed);
    deleted.push(...parsed.deleted);
  }

  const deletedSet = new Set(deleted);
  const paths = changed.filter((entry) => !deletedSet.has(entry));
  if (selection.includeUntracked) {
    const untracked = requireGit(
      git(["ls-files", "--others", "--exclude-standard", "-z"]),
      "git ls-files",
    );
    paths.push(...splitNul(untracked));
  }

  const unique = [...new Set(paths)].sort();
  const componentSuffixes = options.sourceExtensions ?? [];
  return {
    base: selection.base,
    dirty,
    touched: unique.filter((entry) => isSourceFile(entry, componentSuffixes)),
    deleted: [...deletedSet].sort(),
    nonSource: unique.filter((entry) => !isSourceFile(entry, componentSuffixes)),
  };
}

/**
 * The `--changed` header. It names the diff base, how many touched files were
 * source/deleted/non-source, and which trees the source files mapped to, so the
 * scope decision is visible before any finding text.
 */
export function renderChangedHeader(
  changed: ChangedFiles,
  mapping: ChangedTreeMapping,
  clearedUnderTree: number,
): string {
  const analyzed =
    mapping.trees.reduce((total, entry) => total + entry.files.length, 0) - clearedUnderTree;
  const names = mapping.trees.map((entry) => entry.tree.id).join(", ") || "none";
  const lines = [
    `arch:check --changed  base: ${changed.base}`,
    `  touched source files: ${changed.touched.length} (deleted excluded: ${changed.deleted.length}; non-source excluded: ${changed.nonSource.length})`,
    `  analyzed by tree: ${analyzed} in ${names}`,
  ];
  const outOfScope = mapping.outOfScope.length + clearedUnderTree;
  if (outOfScope > 0) {
    lines.push(`  recorded out of scope: ${outOfScope}`);
  }
  lines.push(...exemptSummaryLines(mapping).map((line) => `  ${line}`), "");
  return `${lines.join("\n")}\n`;
}

/**
 * One deterministic line per deferral slice. Recorded deferrals are a known
 * state, not a silent skip: a touched deferred package is always named with
 * its slice, packages alphabetically.
 */
export function exemptSummaryLines(mapping: ChangedTreeMapping): string[] {
  const bySlice = new Map<string, string[]>();
  for (const entry of mapping.exempt) {
    const names = bySlice.get(entry.deferredTo) ?? [];
    names.push(path.posix.basename(entry.root));
    bySlice.set(entry.deferredTo, names);
  }
  return [...bySlice.entries()]
    .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
    .map(([slice, names]) => {
      const packages = [...new Set(names)].sort();
      return `exempt: ${packages.length} package${packages.length === 1 ? "" : "s"} deferred to ${slice} (${packages.join(", ")})`;
    });
}

/** One touched tree and the touched source files that belong to it. */
interface TouchedTree {
  readonly tree: ArchTree;
  /** The tree's merged policy: changed-mode scoping uses its own conventions (A3). */
  readonly policy: ArchManifest;
  readonly files: readonly string[];
}

/** The changed-mode mapping: analyzed trees, cleared paths, and coverage errors. */
export interface ChangedTreeMapping {
  readonly trees: readonly TouchedTree[];
  /** Touched source paths cleared by sourceOutOfScope or a tree exclude entry. */
  readonly outOfScope: readonly string[];
  /** Touched packages cleared by a pinned coverage deferral; reported, never silent. */
  readonly exempt: readonly Pick<CoverageExemption, "root" | "deferredTo">[];
  /** Fail-closed coverage problems; any entry means the command exits 2. */
  readonly problems: readonly ChangedCoverageProblem[];
}

/** One changed-mode coverage failure: an exit-2 condition, never a verdict. */
interface ChangedCoverageProblem {
  readonly code: string;
  readonly message: string;
}

/**
 * The longest tree root containing a repo-relative path, or `undefined`.
 * Registry roots are disjoint (the guard rejects nesting), but the longest
 * match keeps sibling prefixes (`packages/app` vs `packages/app-x`) and a
 * caller-supplied nested root unambiguous and deterministic.
 */
export function treeForFile(trees: readonly ArchTree[], filePath: string): ArchTree | undefined {
  let match: ArchTree | undefined;
  for (const tree of trees) {
    const inside =
      tree.root === "" || filePath === tree.root || filePath.startsWith(`${tree.root}/`);
    if (!inside) {
      continue;
    }
    if (match === undefined || tree.root.length > match.root.length) {
      match = tree;
    }
  }
  return match;
}

/**
 * `sourceOutOfScope` globs that may clear a path. Every entry passes the shared
 * validator, so a broad or reasonless record clears nothing.
 */
export function sourceOutOfScopeGlobs(registry: ArchRegistry): readonly string[] {
  const treeRoots = registry.trees.map((tree) => tree.root);
  return registry.sourceOutOfScope
    .filter((entry) => sourceOutOfScopeProblem(entry, treeRoots) === null)
    .map((entry) => entry.path);
}

/**
 * Maps touched source files to their trees by longest root and fails closed on
 * a path outside every tree unless a reasoned `sourceOutOfScope` entry clears
 * it or a pinned `coverageExemption` covers it. A valid deferral is reported,
 * not silently dropped; an exemption without a known slice stays closed. The
 * CLI's analyzed-set check is a second phase, so it cannot disagree with the graph.
 */
export function mapTouchedToTrees(
  registry: ArchRegistry,
  touched: readonly string[],
): ChangedTreeMapping {
  const cleared = sourceOutOfScopeGlobs(registry);
  const deferred = registry.coverageExemptions.filter(
    (entry) =>
      entry.reason.trim() !== "" &&
      coverageExemptionProblem(entry, registry.coverageDeferralSlices ?? []) === null,
  );
  const byTree = new Map<string, string[]>();
  const exempt = new Map<string, Pick<CoverageExemption, "root" | "deferredTo">>();
  const outOfScope: string[] = [];
  const problems: ChangedCoverageProblem[] = [];

  for (const filePath of touched) {
    const tree = treeForFile(registry.trees, filePath);
    if (tree === undefined) {
      const exemption = deferred
        .filter((entry) => filePath === entry.root || filePath.startsWith(`${entry.root}/`))
        .sort((left, right) => right.root.length - left.root.length)[0];
      if (exemption !== undefined) {
        exempt.set(exemption.root, {
          root: exemption.root,
          deferredTo: exemption.deferredTo,
        });
      } else if (matchesAnyGlob(cleared, filePath)) {
        outOfScope.push(filePath);
      } else {
        problems.push({
          code: "changed-file-outside-trees",
          message: `touched source file "${filePath}" is not under any tree root and is not recorded in sourceOutOfScope with a reason`,
        });
      }
      continue;
    }

    if (matchesAnyGlob(treeExcludeGlobs(tree), filePath)) {
      outOfScope.push(filePath);
    } else {
      byTree.set(tree.id, [...(byTree.get(tree.id) ?? []), filePath]);
    }
  }

  return {
    trees: registry.trees
      .filter((tree) => byTree.has(tree.id))
      .map((tree) => ({
        tree,
        policy: treeManifest(registry, tree),
        files: byTree.get(tree.id) ?? [],
      })),
    exempt: [...exempt.values()].sort((left, right) =>
      left.root < right.root ? -1 : left.root > right.root ? 1 : 0,
    ),
    outOfScope,
    problems,
  };
}
