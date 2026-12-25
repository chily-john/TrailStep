/**
 * Generic tree-policy validators and helpers. They are shared by manifest
 * validation and the fail-closed coverage guard, so the two cannot disagree
 * about what a valid registry or exclusion is.
 */

import path from "node:path";
import {
  type ArchTree,
  type ComponentParserId,
  type CoverageExemption,
  DEFAULT_SOURCE_EXTENSIONS,
  type LanguageAdapter,
  type SourceOutOfScope,
  type TreeExclude,
  type TreePolicyProblem,
} from "./manifest-types.js";

/**
 * The declared package roots, sorted and deduplicated. This is the single
 * reader for the optional package model: an absent model means no package
 * rules run, and no generic tree analysis consults pnpm or package.json.
 */
export function packageModelRoots(
  model: { readonly packages: readonly string[] } | undefined,
): readonly string[] {
  return model === undefined
    ? []
    : [...new Set(model.packages)].sort((left, right) =>
        left < right ? -1 : left > right ? 1 : 0,
      );
}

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

/** The tree's path-only inventory adapters. */
export function treePathOnlyAdapters(tree: ArchTree): readonly LanguageAdapter[] {
  return treeAdapters(tree).filter((adapter) => adapter.role === "path-only");
}

/** True when the tree declares at least one path-only adapter. */
export function treeHasPathOnlyAdapter(tree: ArchTree): boolean {
  return treePathOnlyAdapters(tree).length > 0;
}

/**
 * True only when a tree may omit its tsconfig because it declares a path-only
 * adapter and does not explicitly name a tsconfig file. An explicitly declared
 * tsconfig is configuration data: when its path is missing the tree fails
 * closed even if path-only adapters could inventory other files.
 */
export function treeAllowsMissingTsconfig(tree: ArchTree): boolean {
  return tree.tsconfig === undefined && treeHasPathOnlyAdapter(tree);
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

/** Every path-only extension the trees declare, sorted. */
export function treePathOnlyExtensions(trees: readonly ArchTree[]): readonly string[] {
  const extensions = new Set<string>();
  for (const tree of trees) {
    for (const adapter of treeAdapters(tree)) {
      if (adapter.role === "path-only") {
        extensions.add(adapter.extension);
      }
    }
  }
  return [...extensions].sort();
}

const ADAPTER_ID_PATTERN = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;

/** The component parser kinds the generic checker ships with. */
export const DEFAULT_COMPONENT_PARSERS: readonly ComponentParserId[] = ["script-block"];

/**
 * A tree's adapter declarations, or an empty list when valid data. Shared by
 * `registryProblems` so every tree gets the same fail-closed checks. An adapter
 * is declaration data: a bad one never resolves an import. `componentParsers`
 * is the run's registered parser vocabulary (defaults to the built-ins), so a
 * consumer-registered parser kind validates without weakening malformed checks.
 */
export function treeAdapterProblems(
  tree: ArchTree,
  componentParsers: readonly ComponentParserId[] = DEFAULT_COMPONENT_PARSERS,
): readonly TreePolicyProblem[] {
  const problems: TreePolicyProblem[] = [];
  const add = (code: string, message: string): void => {
    problems.push({ code, message });
  };
  const sourceExtensions = treeSourceExtensions(tree);
  const seenIds = new Set<string>();
  const seenPairs = new Set<string>();
  const roleByExtension = new Map<string, string>();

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
    if (role !== "asset" && role !== "component" && role !== "path-only") {
      add(
        "tree-adapter-role-invalid",
        `${prefix} role "${role}" must be asset, component, or path-only`,
      );
    } else {
      const previousRole = roleByExtension.get(adapter.extension);
      if (previousRole !== undefined && previousRole !== role) {
        add(
          "tree-adapter-extension-role-conflict",
          `${prefix} extension "${adapter.extension}" is already declared with role "${previousRole}"; one extension has one role`,
        );
      } else {
        roleByExtension.set(adapter.extension, role);
      }
    }
    if (role === "path-only" && query !== undefined) {
      add("tree-adapter-query-forbidden", `${prefix} path-only adapters must not declare a query`);
    }
    if (adapter.role === "component") {
      if (adapter.parser === undefined) {
        add("tree-adapter-parser-missing", `${prefix} component adapters must declare a parser`);
      } else if (!componentParsers.includes(adapter.parser)) {
        add(
          "tree-adapter-parser-unknown",
          `${prefix} parser "${adapter.parser}" is not a registered component parser (${componentParsers.join(", ")})`,
        );
      }
    } else if (adapter.parser !== undefined) {
      add(
        "tree-adapter-parser-forbidden",
        `${prefix} asset and path-only adapters must not declare a parser`,
      );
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
        } else if (glob.startsWith("/") || glob.split("/").includes("..") || glob.includes("\\")) {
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
  if (
    entry.glob.startsWith("/") ||
    entry.glob.split("/").includes("..") ||
    entry.glob.includes("\\")
  ) {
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
 * follow it. A tree-root glob (`packages/app/**`) starts at the root; `**` and
 * start at an ancestor. A wildcard path with its own literal stem below the
 * root (`packages/app/generated/**`) stays narrow and is not an eclipse.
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
export function coverageExemptionProblem(
  exemption: CoverageExemption,
  knownSlices: readonly string[] = [],
): TreePolicyProblem | null {
  const deferredTo: string | undefined = exemption.deferredTo;
  if (deferredTo === undefined || deferredTo.trim() === "") {
    return {
      code: "coverage-exemption-deferred-to-missing",
      message: `coverage exemption "${exemption.root}" has no deferredTo slice`,
    };
  }
  if (knownSlices.length > 0 && !knownSlices.includes(deferredTo)) {
    return {
      code: "coverage-exemption-deferred-to-unknown",
      message: `coverage exemption "${exemption.root}" defers to unknown slice "${deferredTo}"; known slices: ${knownSlices.join(", ")}`,
    };
  }
  return null;
}

/**
 * Path helpers shared by the schema validators and the engine.
 *
 * Every comparison uses `node:path`, never a string `split("/")` on a raw
 * filesystem path: on Windows a path uses `\` and splitting on `/` would make a
 * nested folder look like a single segment. The manifest's declared roots are
 * `/`-separated by contract, and `path.resolve` normalizes them to the host
 * separator. Kept in this module so the schema folder stays within its width
 * budget while still exposing one path-helper home.
 */

/** Converts a native path to the `/`-separated form used in graph output. */
function toPosixPath(value: string): string {
  return path.sep === "/" ? value : value.split(path.sep).join("/");
}

/**
 * True when `child` is strictly inside `parent`. Uses `path.relative`, so a
 * sibling whose name merely starts with the parent's name is not inside it,
 * and a different Windows drive is never inside.
 */
export function isInside(parent: string, child: string): boolean {
  const relative = path.relative(parent, child);

  return (
    relative !== "" &&
    relative !== ".." &&
    !relative.startsWith(`..${path.sep}`) &&
    !path.isAbsolute(relative)
  );
}

/** The project-root-relative, `/`-separated path used in every graph record. */
export function relativePosixPath(parent: string, child: string): string {
  return toPosixPath(path.relative(parent, child));
}

/** Locale-independent string order, so golden JSON is byte-stable across machines. */
export function compareStrings(a: string, b: string): number {
  if (a < b) {
    return -1;
  }
  if (a > b) {
    return 1;
  }
  return 0;
}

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
