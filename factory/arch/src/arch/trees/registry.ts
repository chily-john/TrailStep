/**
 * The assembled tree registry and the tree-policy validators.
 *
 * `TREES` fixes the order the scorecard, SARIF and generated skill emit; the
 * validators are shared by manifest validation and the fail-closed coverage
 * guard, so the two cannot disagree about what a valid registry or exclusion
 * is.
 */

import path from "node:path";
import { CLI_TREE } from "./cli-tree.js";
import { CORE_TREE, FACTORY_ARCH_TREE } from "./core-trees.js";
import { CREATE_FLOWS_TREE } from "./create-flows-tree.js";
import { REPORT_PACKAGE_TREES, reportTree } from "./report-trees.js";
import {
  type ArchTree,
  COVERAGE_DEFERRAL_SLICES,
  type ComponentParserId,
  type CoverageExemption,
  DEFAULT_SOURCE_EXTENSIONS,
  type LanguageAdapter,
  type SourceOutOfScope,
  type TreeExclude,
  type TreePolicyProblem,
} from "./tree-types.js";

/**
 * Registry order: core, the checker, `authoring`, `cli`, `create-flows`, then the
 * rest; stable so scorecard, SARIF and skill order do not move.
 */
export const TREES = [
  CORE_TREE,
  FACTORY_ARCH_TREE,
  ...REPORT_PACKAGE_TREES.filter((spec) => spec.id === "authoring").map(reportTree),
  CLI_TREE,
  CREATE_FLOWS_TREE,
  ...REPORT_PACKAGE_TREES.filter((spec) => spec.id !== "authoring").map(reportTree),
] as const;

/** The historical blocking tree's id; named where a core-specific reading is intended. */
export const CORE_TREE_ID = "core";

/**
 * Layer-configuration problems, or an empty list when the ladder is valid data.
 *
 * Shared by registry validation and the fail-closed coverage guard, so the CLI
 * exits 2 on an empty ladder, a duplicate or non-kebab-case id, a tree without
 * a layer, or a tree naming a layer the project does not declare. The rule
 * layer never guesses a missing layer: this validation runs first.
 */
export function treeLayerProblems(registry: {
  readonly treeLayers: readonly string[];
  readonly trees: readonly Pick<ArchTree, "id" | "layer">[];
}): readonly TreePolicyProblem[] {
  const problems: TreePolicyProblem[] = [];
  const add = (code: string, message: string): void => {
    problems.push({ code, message });
  };
  const layerPattern = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;

  if (registry.treeLayers.length === 0) {
    add("tree-layers-empty", "treeLayers must declare at least one layer id");
  }
  const seen = new Set<string>();
  for (const layer of registry.treeLayers) {
    if (!layerPattern.test(layer)) {
      add("tree-layer-name-invalid", `tree layer id "${layer}" must be non-empty kebab-case`);
    }
    if (seen.has(layer)) {
      add("tree-layer-duplicate", `tree layer id "${layer}" is declared more than once`);
    }
    seen.add(layer);
  }

  for (const tree of registry.trees) {
    if (tree.layer.trim() === "") {
      add("tree-layer-missing", `tree "${tree.id}" declares no layer`);
    } else if (!seen.has(tree.layer)) {
      add(
        "tree-layer-unknown",
        `tree "${tree.id}" names layer "${tree.layer}", which treeLayers does not declare (${registry.treeLayers.join(", ")})`,
      );
    }
  }

  return problems;
}

/** The tree's absolute tsconfig path (`<root>/tsconfig.json` by default). */
export function treeTsconfigPath(repoRoot: string, tree: ArchTree): string {
  return path.join(repoRoot, tree.tsconfig ?? path.posix.join(tree.root, "tsconfig.json"));
}

/** The tree's source extensions, with the TypeScript default applied. */
export function treeSourceExtensions(tree: ArchTree): readonly string[] {
  return tree.sourceExtensions ?? DEFAULT_SOURCE_EXTENSIONS;
}

/** The tree's declared adapters; absent means TS-only resolution. */
export function treeAdapters(tree: ArchTree): readonly LanguageAdapter[] {
  return tree.adapters ?? [];
}

/**
 * Every component extension the trees declare. Changed mode treats a touched
 * file with one of these suffixes as source: the adapter resolves and parses
 * it, so a component edit is analyzable instead of silently non-source. Asset
 * suffixes stay non-source in this slice.
 */
export function treeComponentExtensions(trees: readonly ArchTree[]): readonly string[] {
  const extensions = new Set<string>();
  for (const tree of trees) {
    for (const adapter of treeAdapters(tree)) {
      if (adapter.role === "component") {
        extensions.add(adapter.extension);
      }
    }
  }
  return [...extensions].sort();
}

const ADAPTER_ID_PATTERN = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;
const KNOWN_COMPONENT_PARSERS: readonly ComponentParserId[] = ["script-block"];

/**
 * A tree's adapter declarations, or an empty list when valid data. Shared by
 * `registryProblems` so every tree (core included) gets the same fail-closed
 * checks. An adapter is declaration data: a bad one never resolves an import.
 */
export function treeAdapterProblems(tree: ArchTree): readonly TreePolicyProblem[] {
  const problems: TreePolicyProblem[] = [];
  const add = (code: string, message: string): void => {
    problems.push({ code, message });
  };
  const sourceExtensions = treeSourceExtensions(tree);
  const seenIds = new Set<string>();
  const seenPairs = new Set<string>();

  for (const adapter of treeAdapters(tree)) {
    const prefix = `tree "${tree.id}" adapter "${adapter.id}"`;
    if (!ADAPTER_ID_PATTERN.test(adapter.id)) {
      add("tree-adapter-id-invalid", `${prefix} id must be non-empty kebab-case`);
    }
    if (seenIds.has(adapter.id)) {
      add("tree-adapter-id-duplicate", `${prefix} id is declared more than once`);
    }
    seenIds.add(adapter.id);

    if (
      !adapter.extension.startsWith(".") ||
      adapter.extension.length < 2 ||
      adapter.extension !== adapter.extension.toLowerCase() ||
      /[/?*\\\s]/.test(adapter.extension)
    ) {
      add(
        "tree-adapter-extension-invalid",
        `${prefix} extension "${adapter.extension}" must be a lowercase dot-prefixed extension with no path or query characters`,
      );
    }
    if (sourceExtensions.includes(adapter.extension)) {
      add(
        "tree-adapter-extension-overlap",
        `${prefix} extension "${adapter.extension}" is already a declared TypeScript source extension`,
      );
    }

    const query = adapter.query;
    if (query !== undefined && (query === "" || !query.startsWith("?") || query.includes("/"))) {
      add(
        "tree-adapter-query-invalid",
        `${prefix} query "${query}" must be absent or start with "?" and contain no "/"`,
      );
    }

    const role: string = adapter.role;
    if (role !== "asset" && role !== "component") {
      add("tree-adapter-role-invalid", `${prefix} role "${role}" must be asset or component`);
    }
    if (adapter.role === "component") {
      if (adapter.parser === undefined) {
        add("tree-adapter-parser-missing", `${prefix} component adapters must declare a parser`);
      } else if (!KNOWN_COMPONENT_PARSERS.includes(adapter.parser)) {
        add(
          "tree-adapter-parser-unknown",
          `${prefix} parser "${adapter.parser}" is not a known component parser (${KNOWN_COMPONENT_PARSERS.join(", ")})`,
        );
      }
    } else if (adapter.parser !== undefined) {
      add("tree-adapter-parser-forbidden", `${prefix} asset adapters must not declare a parser`);
    }

    const pair = `${adapter.extension}\u0000${query ?? ""}`;
    if (seenPairs.has(pair)) {
      add(
        "tree-adapter-overlap",
        `${prefix} repeats the (extension, query) pair "${adapter.extension}${query ?? ""}" already declared by another adapter`,
      );
    }
    seenPairs.add(pair);

    const include = adapter.include;
    if (include !== undefined) {
      if (include.length === 0) {
        add(
          "tree-adapter-glob-empty",
          `${prefix} include must list at least one tree-relative glob when declared`,
        );
      }
      for (const glob of include) {
        if (glob.trim() === "") {
          add("tree-adapter-glob-empty", `${prefix} include contains an empty glob`);
        } else if (glob.startsWith("/") || glob.includes("..") || glob.includes("\\")) {
          add(
            "tree-adapter-glob-invalid",
            `${prefix} include glob "${glob}" must be tree-relative and stay inside the tree`,
          );
        } else if (glob.replace(/[*?/]/g, "") === "") {
          add(
            "tree-adapter-glob-vacuous",
            `${prefix} include glob "${glob}" matches every path in the tree; an include must narrow the adapter, not restate the whole tree`,
          );
        }
      }
    }
  }

  return problems;
}

/**
 * The `include`/`exclude` globs in project-root-relative form. The registry
 * writes them tree-root-relative (like a tsconfig), the engine consumes them
 * project-root-relative, so the join happens here once.
 */
export function treeIncludeGlobs(tree: ArchTree): readonly string[] {
  return (tree.include ?? []).map((glob) => path.posix.join(tree.root, glob));
}

export function treeExcludeGlobs(tree: ArchTree): readonly string[] {
  return (tree.exclude ?? []).map((entry) => path.posix.join(tree.root, entry.glob));
}

/**
 * Escapes one glob into a regular expression. `**` spans path segments, `*`
 * and `?` stay inside one segment. Patterns are repo-relative and anchored, so
 * `scripts/**` never matches `packages/scripts/...` and `*.config.ts` never
 * matches a nested config.
 */
export function globToRegExp(glob: string): RegExp {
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
 * A tree exclusion problem, or null when the entry is valid data. Shared by
 * the registry validator and the fail-closed coverage guard so the two cannot
 * disagree about what a reason is, which globs are legal, or which exclusion
 * would make coverage vacuous.
 */
export function treeExcludeProblem(treeId: string, entry: TreeExclude): TreePolicyProblem | null {
  const prefix = `tree "${treeId}" exclude`;
  if (entry.glob.trim() === "") {
    return { code: "tree-glob-empty", message: `${prefix} contains an empty glob` };
  }
  if (entry.glob.startsWith("/") || entry.glob.includes("..")) {
    return {
      code: "tree-glob-invalid",
      message: `${prefix} glob "${entry.glob}" must be tree-relative and stay inside the tree`,
    };
  }
  if (entry.reason.trim() === "") {
    return {
      code: "tree-exclude-reason-missing",
      message: `${prefix} glob "${entry.glob}" has no reason`,
    };
  }
  // A glob with no literal segment (`**`, `**/*`, `*`) matches an empty path,
  // so it matches the tree root itself and would exclude every source file.
  if (entry.glob.replace(/[*?/]/g, "") === "") {
    return {
      code: "tree-exclude-vacuous",
      message: `${prefix} glob "${entry.glob}" matches every path in the tree, so coverage would be vacuous`,
    };
  }
  return null;
}

/**
 * True when the glob's literal stem covers the tree root and only wildcards
 * follow it. `packages/core/**` starts at the root; `packages/**` and `**`
 * start at an ancestor. A wildcard path with its own literal stem below the
 * root (`packages/core/generated/**`) stays narrow and is not an eclipse.
 */
function eclipsesTreeRoot(glob: string, treeRoot: string): boolean {
  const root = treeRoot.replace(/\/+$/, "");
  const entryPath = glob.replace(/\/+$/, "");
  if (root === "" || entryPath === "" || entryPath === root) return true;
  const firstWildcard = entryPath.search(/[*?]/);
  if (firstWildcard === -1) return false;
  const literal = entryPath.slice(0, firstWildcard);
  // Only a wildcard-only remainder can reach every path in the tree; a
  // remainder with literal text names specific files.
  if (!/^[*?/]+$/.test(entryPath.slice(firstWildcard))) {
    return false;
  }
  const stem = literal.endsWith("/") ? literal.slice(0, -1) : literal;
  return stem === "" || root.startsWith(stem);
}

/**
 * A `sourceOutOfScope` problem, or null when the entry is valid data. Shared
 * by `registryProblems` and `coverageProblems` so the validator and the
 * fail-closed guard cannot disagree about which entry is narrow enough to
 * clear a path. An entry that equals or eclipses a tree root is rejected: both
 * the changed gate and the static guard consult this list, so one recorded
 * reason must not be able to make a whole tree's coverage vacuous.
 */
export function sourceOutOfScopeProblem(
  entry: SourceOutOfScope,
  treeRoots: readonly string[],
): TreePolicyProblem | null {
  if (entry.path.trim() === "") {
    return {
      code: "source-out-of-scope-path-missing",
      message: "a sourceOutOfScope entry has no path",
    };
  }
  if (entry.reason.trim() === "") {
    return {
      code: "source-out-of-scope-reason-missing",
      message: `sourceOutOfScope entry "${entry.path}" has no reason`,
    };
  }
  for (const treeRoot of treeRoots) {
    if (eclipsesTreeRoot(entry.path, treeRoot)) {
      return {
        code: "source-out-of-scope-vacuous",
        message: `sourceOutOfScope entry "${entry.path}" equals or eclipses tree root "${treeRoot}", so one reason could clear the whole tree; record a narrower path under the root instead`,
      };
    }
  }
  return null;
}

/** A coverage deferral problem, or null when the exemption names a known slice. */
export function coverageExemptionProblem(exemption: CoverageExemption): TreePolicyProblem | null {
  const deferredTo: string | undefined = exemption.deferredTo;
  if (deferredTo === undefined || deferredTo.trim() === "") {
    return {
      code: "coverage-exemption-deferred-to-missing",
      message: `coverage exemption "${exemption.root}" has no deferredTo slice`,
    };
  }
  if (!(COVERAGE_DEFERRAL_SLICES as readonly string[]).includes(deferredTo)) {
    return {
      code: "coverage-exemption-deferred-to-unknown",
      message: `coverage exemption "${exemption.root}" defers to unknown slice "${deferredTo}"; known slices: ${COVERAGE_DEFERRAL_SLICES.join(", ")}`,
    };
  }
  return null;
}
