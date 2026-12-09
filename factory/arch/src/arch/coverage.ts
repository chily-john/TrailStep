/**
 * The fail-closed coverage guard.
 *
 * Coverage is filesystem-derived, never tsconfig-derived: a tree is a folder
 * plus source extensions, and every matching file must either be analyzed or be
 * recorded out of scope with a reason. The tsconfig only decides which files
 * the analyzer *can* see; a file the tsconfig silently omits still fails here.
 *
 * Workspace packages are discovered from `packages/*` and `factory/*`
 * `package.json` files. A package is covered when it is exactly one tree root
 * or carries a `coverageExemption` with a reason; an unlisted package is an
 * operational error in every CLI mode (exit 2), so a new package cannot be
 * silently invisible to the checker.
 *
 * One circular import is deliberate: `coverage.ts` imports the tree helpers,
 * and the registry (`manifest.ts`) imports the tree data, but neither imports
 * coverage. Keeping the guard out of the registry means the S0 scope decision
 * (two trees) and the coverage rule (every package is a tree or an exemption)
 * can be reviewed as one list without a dependency cycle.
 */

import { existsSync, readdirSync, realpathSync, statSync } from "node:fs";
import path from "node:path";
import ts from "typescript";
import { compareStrings, isInside, relativePosixPath } from "./engine/path-utils.js";
import { loadTsconfig } from "./engine/tsconfig.js";
import type { ArchRegistry } from "./manifest.js";
import type { ArchTree } from "./trees.js";
import {
  treeExcludeGlobs,
  treeIncludeGlobs,
  treeSourceExtensions,
  treeTsconfigPath,
} from "./trees.js";

/** One coverage failure; the same shape as a manifest problem, on purpose. */
export interface CoverageProblem {
  readonly code: string;
  readonly message: string;
}

/** Directories that never hold analyzed package source. */
const IGNORED_DIRECTORY_NAMES = new Set([
  "node_modules",
  "dist",
  "coverage",
  ".turbo",
  ".git",
  ".trailstep",
  ".vite",
  "coverage-tmp",
]);

/** The workspace roots that declare packages in `pnpm-workspace.yaml`. */
const WORKSPACE_DIRECTORIES = ["packages", "factory"] as const;

/**
 * Escapes one glob into a regular expression. `**` spans path segments, `*`
 * and `?` stay inside one segment. Patterns are repo-relative and anchored, so
 * `scripts/**` never matches `packages/scripts/...` and `*.config.ts` never
 * matches a nested config.
 */
function globToRegExp(glob: string): RegExp {
  let pattern = "";
  for (let index = 0; index < glob.length; index += 1) {
    const character = glob[index];
    if (character === "*") {
      if (glob[index + 1] === "*") {
        index += 1;
        if (glob[index + 1] === "/") {
          index += 1;
          pattern += "(?:.*/)?";
        } else {
          pattern += ".*";
        }
      } else {
        pattern += "[^/]*";
      }
    } else if (character === "?") {
      pattern += "[^/]";
    } else if (character !== undefined) {
      pattern += character.replace(/[.+^${}()|[\]\\]/g, "\\$&");
    }
  }
  return new RegExp(`^${pattern}$`);
}

/** True when the repo-relative path matches any of the globs. */
export function matchesAnyGlob(globs: readonly string[], filePath: string): boolean {
  return globs.some((glob) => globToRegExp(glob).test(filePath));
}

/**
 * Recursively lists files under `directory`, skipping build/tooling output.
 *
 * Every entry is classified with `statSync`, which follows symlinks, so a
 * symlinked file or folder is enumerated under its lexical path. This differs
 * from `ts.sys.readDirectory` when one real directory is reachable twice (two
 * sibling links, for example): coverage enumerates both lexical paths, while
 * TypeScript dedups by real path and analyzes the files once, so a file seen
 * only through the extra path can surface as `source-file-uncovered` with
 * `exclude`/`sourceOutOfScope` as the clearing path. `ancestors` holds the
 * real paths on the current branch, so a symlink cycle terminates instead of
 * recursing forever. A broken symlink throws rather than disappearing: the
 * guard must not silently skip an entry it cannot classify.
 */
function walkFiles(
  directory: string,
  ancestors: ReadonlySet<string> = new Set(),
): readonly string[] {
  const realDirectory = realpathSync(directory);
  if (ancestors.has(realDirectory)) {
    return [];
  }
  const branch = new Set(ancestors).add(realDirectory);
  const files: string[] = [];
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const absolute = path.join(directory, entry.name);
    let stats: ReturnType<typeof statSync>;
    try {
      stats = statSync(absolute);
    } catch {
      throw new Error(
        `coverage cannot enumerate "${absolute}": it is a broken symlink or an unreadable entry`,
      );
    }
    if (stats.isDirectory()) {
      if (IGNORED_DIRECTORY_NAMES.has(entry.name)) {
        continue;
      }
      files.push(...walkFiles(absolute, branch));
    } else if (stats.isFile()) {
      files.push(absolute);
    }
  }
  return files;
}

/**
 * The workspace package roots (`packages/<pkg>`, `factory/<pkg>`), sorted and
 * `/`-separated. A package is a directory with a `package.json`; a directory
 * without one is not a workspace package and is not the guard's business.
 */
export function discoverWorkspacePackages(root: string): readonly string[] {
  const packages: string[] = [];
  for (const workspace of WORKSPACE_DIRECTORIES) {
    const directory = path.join(root, workspace);
    if (!existsSync(directory)) {
      continue;
    }
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      if (!entry.isDirectory()) {
        continue;
      }
      if (existsSync(path.join(directory, entry.name, "package.json"))) {
        packages.push(path.posix.join(workspace, entry.name));
      }
    }
  }
  return packages.sort(compareStrings);
}

/**
 * The files the graph analyzes for a tree: every tsconfig input, plus the
 * tree's `include` globs, minus its `exclude` globs. The tsconfig inputs are
 * kept even when they fall outside the tree root: the graph analyzes them too,
 * and `coverageProblems` rejects that with `source-file-outside-tree-root`.
 * Returned as repo-relative `/`-separated paths, sorted, so it compares
 * directly with a graph's `files[].path`.
 *
 * A missing tsconfig is not an exception here: the caller reports it as a
 * coverage problem ("no source adapter configured for tree X") in every mode.
 */
export function analyzedTreeFiles(tree: ArchTree, root: string): readonly string[] {
  const tsconfig = treeTsconfigPath(root, tree);
  if (!existsSync(tsconfig)) {
    return [];
  }
  const loaded = loadTsconfig(tsconfig);
  const files = new Set<string>();

  for (const fileName of loaded.fileNames) {
    files.add(path.resolve(fileName));
  }

  const includeGlobs = treeIncludeGlobs(tree);
  if (includeGlobs.length > 0) {
    const excluded = treeExcludeGlobs(tree);
    const matched = ts.sys.readDirectory(
      root,
      treeSourceExtensions(tree),
      excluded.length === 0 ? undefined : excluded,
      includeGlobs,
    );
    for (const fileName of matched) {
      files.add(path.resolve(fileName));
    }
  }

  return [...files].map((fileName) => relativePosixPath(root, fileName)).sort(compareStrings);
}

/** Every file under the tree root whose extension makes it source. */
export function enumeratedTreeFiles(tree: ArchTree, root: string): readonly string[] {
  const treeRoot = path.join(root, tree.root);
  if (!existsSync(treeRoot) || !statSync(treeRoot).isDirectory()) {
    return [];
  }
  const extensions = treeSourceExtensions(tree);
  return walkFiles(treeRoot)
    .filter((fileName) => extensions.some((extension) => fileName.endsWith(extension)))
    .map((fileName) => relativePosixPath(root, fileName))
    .sort(compareStrings);
}

/**
 * All coverage failures against one registry and tree root. Deterministic:
 * package problems first, then each tree in registry order with its files
 * sorted. Any entry means the CLI must exit 2 before an architecture verdict.
 */
export function coverageProblems(manifest: ArchRegistry, root: string): readonly CoverageProblem[] {
  const problems: CoverageProblem[] = [];
  const add = (code: string, message: string): void => {
    problems.push({ code, message });
  };

  const treeRoots = new Set(manifest.trees.map((tree) => tree.root));
  const exemptions = new Set(manifest.coverageExemptions.map((entry) => entry.root));

  // Roots must be disjoint: nested trees double-analyze files and make both
  // the graph and the scorecard ambiguous. Duplicate roots are the equality
  // case of the same defect.
  for (let left = 0; left < manifest.trees.length; left += 1) {
    for (let right = left + 1; right < manifest.trees.length; right += 1) {
      const first = manifest.trees[left]?.root ?? "";
      const second = manifest.trees[right]?.root ?? "";
      if (first === second) {
        add("tree-root-duplicate", `tree root "${first}" is declared by more than one tree`);
      } else if (first.startsWith(`${second}/`) || second.startsWith(`${first}/`)) {
        add(
          "tree-root-overlap",
          `tree roots "${first}" and "${second}" overlap; every tree root must be a disjoint folder`,
        );
      }
    }
  }

  for (const packageRoot of discoverWorkspacePackages(root)) {
    if (treeRoots.has(packageRoot) || exemptions.has(packageRoot)) {
      continue;
    }
    add(
      "package-unlisted",
      `workspace package "${packageRoot}" is neither a tree root nor a coverage exemption; declare its tree or record an exemption with a reason`,
    );
  }

  for (const exemption of manifest.coverageExemptions) {
    if (exemption.reason.trim() === "") {
      add(
        "coverage-exemption-reason-missing",
        `coverage exemption "${exemption.root}" has no reason`,
      );
    }
    if (!existsSync(path.join(root, exemption.root))) {
      add(
        "coverage-exemption-missing",
        `coverage exemption "${exemption.root}" is not a folder under ${root}`,
      );
    }
  }

  const outOfScopeGlobs = manifest.sourceOutOfScope.map((entry) => entry.path);
  for (const entry of manifest.sourceOutOfScope) {
    if (entry.reason.trim() === "") {
      add(
        "source-out-of-scope-reason-missing",
        `sourceOutOfScope entry "${entry.path}" has no reason`,
      );
    }
  }

  for (const tree of manifest.trees) {
    const treeRoot = path.join(root, tree.root);
    if (!existsSync(treeRoot)) {
      add(
        "tree-root-missing",
        `tree "${tree.id}" root "${tree.root}" does not exist under ${root}`,
      );
      continue;
    }
    const tsconfig = treeTsconfigPath(root, tree);
    if (!existsSync(tsconfig)) {
      add(
        "tree-tsconfig-missing",
        `no source adapter configured for tree "${tree.id}": "${tree.tsconfig ?? path.posix.join(tree.root, "tsconfig.json")}" does not exist under ${root}`,
      );
      continue;
    }

    const analyzed = new Set(analyzedTreeFiles(tree, root));
    const excluded = treeExcludeGlobs(tree);

    // The graph may see files a tree's tsconfig pulls in from outside its
    // root (the engine only filters at the repo root). Those would be analyzed
    // and scored under the wrong tree, so the guard rejects them here rather
    // than relying on a test invariant.
    for (const filePath of analyzed) {
      if (!isInside(treeRoot, path.join(root, filePath))) {
        add(
          "source-file-outside-tree-root",
          `tree "${tree.id}": analyzed file "${filePath}" is outside its root "${tree.root}"; a tsconfig may only analyze files under the tree root`,
        );
      }
    }

    for (const filePath of enumeratedTreeFiles(tree, root)) {
      if (analyzed.has(filePath)) {
        continue;
      }
      if (matchesAnyGlob(excluded, filePath)) {
        continue;
      }
      if (matchesAnyGlob(outOfScopeGlobs, filePath)) {
        continue;
      }
      add(
        "source-file-uncovered",
        `tree "${tree.id}": "${filePath}" matches the tree's source extensions but is not in its analyzed set; add it to include, exclude it, or record it in sourceOutOfScope with a reason`,
      );
    }
  }

  return problems;
}

/** Throws one loud, itemised error when coverage is incomplete. */
export function assertCoverageValid(manifest: ArchRegistry, root: string): void {
  const problems = coverageProblems(manifest, root);
  if (problems.length === 0) {
    return;
  }
  const header = `Architecture coverage is incomplete (${problems.length} problem${
    problems.length === 1 ? "" : "s"
  }) against ${root}:`;
  throw new Error(
    [header, ...problems.map((problem) => `  - [${problem.code}] ${problem.message}`)].join("\n"),
  );
}
