/**
 * The multi-tree registry: one entry per analyzed source tree.
 *
 * A tree is a folder (`root`) plus an id. `tsconfig` is an optional toolchain
 * detail that defaults to `<root>/tsconfig.json`; coverage is computed from the
 * filesystem under `root` using `sourceExtensions`, never from tsconfig
 * membership. `include`/`exclude` globs are tree-root-relative and extend the
 * analyzed file set beyond the tsconfig.
 *
 * This file owns the per-tree policy (ranks, conventions, families, gate). The
 * rule table, budgets, exemptions, demotion protocol and default doc URI stay
 * shared in `manifest.ts`: `treeManifest()` merges them into the one object the
 * engine and the rules consume, so no rule learns that a registry exists.
 *
 * Rollout note: `gate` is rollout metadata only. Core is the historical
 * blocking baseline (`block`); factory-arch and mcp were promoted by their own
 * slices, and the remaining package trees start in `report` until their rollout
 * promotes them. Severity never moves through `gate` — that is the
 * `DemotionRecord` path.
 */

import path from "node:path";
import type { ArchConventions, ArchManifest, RankLayer, UnrankedGroup } from "./manifest.js";

/** How a tree participates in the blocking gates. Rollout-only; never severity. */
export type TreeGate = "report" | "block";

/**
 * The project's package layers, ordered low → high. This is configuration, not
 * vocabulary: a project may declare one layer or twenty, and the rule layer
 * only ever reads the order (`index(layer)`), never a count or a known id.
 *
 * TrailStep's current ladder is data for this project; a future engine/library
 * re-org can reshape it by editing this list and each tree's `layer`.
 */
export const TREE_LAYERS = ["runtime", "surfaces", "transport", "products", "tooling"] as const;

/** A tree-relative exclusion: the glob plus why the source is deliberately outside. */
export interface TreeExclude {
  /** Tree-root-relative glob, the same form `include` uses. */
  readonly glob: string;
  readonly reason: string;
}

/**
 * The slices that may still own a coverage deferral. This is the closed list
 * A1 validates against: "deferred" is a checked slice id, not prose. A new
 * rollout slice that adds a tree adds its id here in that slice, not before.
 */
export const COVERAGE_DEFERRAL_SLICES = ["S3"] as const;

export type CoverageDeferralSlice = (typeof COVERAGE_DEFERRAL_SLICES)[number];

/** One malformed policy entry, in the same shape the validators report. */
export interface TreePolicyProblem {
  readonly code: string;
  readonly message: string;
}

/** One analyzed tree. The body fields are trimmed to just this tree's policy. */
export interface ArchTree {
  /** Stable id used by the scorecard, SARIF, and the generated skill. */
  readonly id: string;
  /**
   * This tree's package layer, one of the registry's `treeLayers` ids. The
   * folder-rank ladder is a SEPARATE scale; layers order packages, ranks order
   * folders inside one tree.
   */
  readonly layer: string;
  /** Repo-relative package root (`packages/core`, `factory/arch`). */
  readonly root: string;
  /** Repo-relative tsconfig; defaults to `<root>/tsconfig.json`. */
  readonly tsconfig?: string;
  /** Tree-root-relative globs added to the analyzed file set beyond the tsconfig. */
  readonly include?: readonly string[];
  /** Tree-root-relative exclusions, each with a reason (A4). */
  readonly exclude?: readonly TreeExclude[];
  /** File extensions that make a file source for coverage; defaults to the TS set. */
  readonly sourceExtensions?: readonly string[];
  readonly gate: TreeGate;
  readonly ranks: readonly RankLayer[];
  readonly unrankedGroups: readonly UnrankedGroup[];
  readonly typeOnlyFamilies: readonly string[];
  readonly contractFamilyRoots: readonly string[];
  readonly conventions: ArchConventions;
  /** Overrides the shared manifest doc URI for this tree's diagnostics. */
  readonly docUri?: string;
}

/** A workspace package deliberately outside every tree, with a recorded reason. */
export interface CoverageExemption {
  /** Repo-relative package root. */
  readonly root: string;
  readonly reason: string;
  /** The rollout slice that adds the tree and retires this exemption (A1). */
  readonly deferredTo: CoverageDeferralSlice;
}

/** A source surface the checker records as out of scope, with a reason. */
export interface SourceOutOfScope {
  /** Repo-relative glob. */
  readonly path: string;
  readonly reason: string;
}

/** The default source-extension set: TypeScript's analyzed file kinds. */
export const DEFAULT_SOURCE_EXTENSIONS = [".ts", ".tsx", ".mts", ".cts"] as const;

/** The core tree's conventions; `factory-arch` is neutral and reuses them. */
const CORE_CONVENTIONS = {
  internalFolder: "internal",
  publicSurfaceFolder: "api",
  crossCuttingTestFolder: "test",
  testSuffix: ".test.ts",
  typeOnlySuffix: ".types.ts",
  schemaSuffix: ".schema.ts",
  fixtureFolderNames: ["fixtures", "__fixtures__"],
  bannedFolderNames: ["utils", "helpers", "common", "misc", "lib"],
  reservedFilenames: ["types.ts", "helpers.ts", "constants.ts", "utils.ts", "index.ts"],
  repeatedPrefixThreshold: 3,
  ncaCandidateDepth: 2,
  packageRootBucket: "(root)",
} as const satisfies ArchConventions;

/**
 * The core tree's rank table (unchanged values).
 *
 * G2's layer order is the flattened `docGroups`: every import must point to a
 * group that appears earlier in it. Rank 0 is ordered `json, contracts`, so
 * `contracts → json` is downward and `json → contracts` is upward — the
 * one-way rule is owned by the order, with no peer-import exception. Folders
 * that share a `targetGroup` share a layer.
 */
const CORE_RANKS = [
  {
    rank: 0,
    docGroups: ["json", "contracts"],
    forbiddenPeers: [],
    groups: [
      {
        name: "json",
        root: "packages/core/src/json",
        targetGroup: "json",
      },
      {
        name: "contracts",
        root: "packages/core/src/contracts",
        targetGroup: "contracts",
      },
    ],
  },
  {
    rank: 1,
    docGroups: ["authoring"],
    forbiddenPeers: [],
    groups: [
      {
        name: "authoring",
        root: "packages/core/src/internal/authoring",
        targetGroup: "authoring",
      },
    ],
  },
  {
    rank: 2,
    docGroups: ["providers", "run-store"],
    // §8.1: rank 2 "May import 0–1" — the two groups of the band are closed
    // to each other. `run-store → providers` is ordered downward by
    // `docGroups`, so the layer list alone would let it pass; this pair is
    // what makes the band exclusion real.
    forbiddenPeers: [{ from: "providers", to: "run-store" }],
    groups: [
      {
        name: "manifests",
        root: "packages/core/src/internal/providers/manifests",
        targetGroup: "providers",
      },
      {
        name: "targeting",
        root: "packages/core/src/internal/providers/targeting",
        targetGroup: "providers",
      },
      {
        name: "cli-runtime",
        root: "packages/core/src/internal/providers/cli-runtime",
        targetGroup: "providers",
      },
      {
        name: "mcp-config",
        root: "packages/core/src/internal/providers/mcp-config",
        targetGroup: "providers",
      },
      {
        name: "run-store",
        root: "packages/core/src/internal/run-store",
        targetGroup: "run-store",
      },
    ],
  },
  {
    rank: 3,
    docGroups: ["execution", "evidence"],
    // §8.1: rank 3 "May import 0–2" and `execution ↮ evidence` — "never, in
    // either direction". `execution → evidence` is caught by the layer order;
    // the reverse edge is ordered downward, so the pair is the load-bearing
    // half.
    forbiddenPeers: [{ from: "execution", to: "evidence" }],
    groups: [
      {
        name: "execution",
        root: "packages/core/src/internal/execution",
        targetGroup: "execution",
      },
      {
        name: "evidence",
        root: "packages/core/src/internal/evidence",
        targetGroup: "evidence",
      },
    ],
  },
] as const satisfies readonly RankLayer[];

/** §8.1: `deprecations` has no rank; a leaf policy artifact that imports rank 0. */
const CORE_UNRANKED_GROUPS = [
  {
    name: "deprecations",
    root: "packages/core/src/deprecations",
    targetGroup: "deprecations",
    allowedImportRanks: [0],
  },
] as const satisfies readonly UnrankedGroup[];

/** The cli tree's one root prefix: a group is `internal/<suffix>`. */
const CLI_INTERNAL = "packages/cli/src/internal";

/**
 * The cli tree's folder ranks, derived from the measured production group graph.
 *
 * Each layer is a set of groups with no upward edge between them. C5 had to put
 * `packages` and `workflows` in one layer because a provider package imported the
 * workflow registry's scope type, while a workflow package installed through the
 * package installer. C6 removed that edge instead of ranking it: the registry's
 * vocabulary (`WorkflowRegistryScope` and its four siblings) is a leaf type
 * module, so it moved to the rank-0 `workflow-vocabulary` capability that both
 * layers now import. `packages` then sits below `workflows`, and the one edge
 * they keep (`workflows/packages → packages/installer`) points down.
 *
 * `command-contract` is rank 0 because 100+ cross-folder imports used to target
 * `command.types.ts` before it became a folder with a door. `workflow-vocabulary`
 * joins it at rank 0: both are shared shape that every higher layer may name,
 * neither imports the other, and a docGroup appears in exactly one rank. `commands`
 * is one layer so a command band may compose another (the `add` command uses the
 * providers command's helpers); `registry` sits above them because it is the only
 * folder that imports every command.
 *
 * `internal/` has exactly eight children — one per rank-0 capability plus
 * `project`, `packages`, `workflows`, `agents`, `notices` and `commands` — which is
 * its G5 owner-folder gate. The next capability under `internal/` needs a band,
 * not a ninth sibling.
 *
 * The table is `[docGroups, groups]` per rank, each group `[root suffix,
 * targetGroup]`. A layer's index IS its rank, a group's root is
 * `packages/cli/src/internal/<suffix>`, and its name is the suffix's last
 * segment — so the validator's name/root rule holds by construction.
 */
const CLI_LAYERS = [
  [
    ["contract"],
    [
      ["command-contract", "contract"],
      ["workflow-vocabulary", "contract"],
    ],
  ],
  [["project"], [["project", "project"]]],
  [["packages"], [["packages", "packages"]]],
  [["workflows"], [["workflows", "workflows"]]],
  [["agents"], [["agents", "agents"]]],
  [["notices"], [["notices", "notices"]]],
  [
    ["commands"],
    [
      ["commands/run-lifecycle", "commands"],
      ["commands/run-control", "commands"],
      ["commands/workflow-library", "commands"],
      ["commands/project-maintenance", "commands"],
      ["commands/integrations", "commands"],
    ],
  ],
  [["registry"], [["commands/registry", "registry"]]],
] as const;

const CLI_RANKS = CLI_LAYERS.map(([docGroups, groups], rank) => ({
  rank,
  docGroups,
  forbiddenPeers: [],
  groups: groups.map(([suffix, targetGroup]) => ({
    name: path.posix.basename(suffix),
    root: `${CLI_INTERNAL}/${suffix}`,
    targetGroup,
  })),
})) satisfies readonly RankLayer[];

/**
 * The cli tree's unranked leaves: helpers whose direction is one-way and tiny.
 * An unranked group is not unconstrained — its `allowedImportRanks` is the whole
 * of what it may import, and an edge outside that list is a G2 violation.
 */
const CLI_UNRANKED_GROUPS = [
  {
    name: "input",
    root: "packages/cli/src/internal/commands/input",
    targetGroup: "command-contract",
    allowedImportRanks: [] as const,
  },
  {
    name: "observe",
    root: "packages/cli/src/internal/commands/observe",
    targetGroup: "command-contract",
    allowedImportRanks: [0] as const,
  },
  {
    name: "test-support",
    root: "packages/cli/src/test-support",
    targetGroup: "command-contract",
    allowedImportRanks: [] as const,
  },
] as const satisfies readonly UnrankedGroup[];

/**
 * Owner folders whose public front door is `<folder>.types.ts` (V-6/N-2).
 * The front-door filename is derived from the folder name, never listed here.
 */
const CORE_TYPE_ONLY_FAMILIES = [
  "packages/core/src/contracts/agents",
  "packages/core/src/contracts/events",
  "packages/core/src/contracts/process",
  "packages/core/src/contracts/run-context",
  "packages/core/src/contracts/shapes",
] as const;

/** W6 has materialized every declared contract family; keep the list empty. */
const CORE_CONTRACT_FAMILY_ROOTS = [] as const;

/** The blocking baseline tree; its values are the historical manifests. */
export const CORE_TREE = {
  id: "core",
  layer: "runtime",
  root: "packages/core",
  tsconfig: "packages/core/tsconfig.json",
  // D4: `packages/core/test` is cross-cutting tests in a separate folder (T-2);
  // the include glob is what brings them into coverage.
  include: ["test/**/*.ts"],
  // `vitest.config.ts` is toolchain, not package source; sourceOutOfScope in
  // the registry records it with a reason instead of silently ignoring it.
  // Core is the historical blocking baseline: S1 consumes this gate instead of
  // hard-coding the core verdict in the CLI.
  gate: "block",
  ranks: CORE_RANKS,
  unrankedGroups: CORE_UNRANKED_GROUPS,
  typeOnlyFamilies: CORE_TYPE_ONLY_FAMILIES,
  contractFamilyRoots: CORE_CONTRACT_FAMILY_ROOTS,
  conventions: CORE_CONVENTIONS,
} as const satisfies ArchTree;

/**
 * The checker's own tree: one unranked group rooted at its `src`, neutral
 * conventions, no families. S2 gave it the same structural guarantees as core
 * (capability folders, owner-named front doors, routed imports), so it is a
 * blocking tree: its strict set must stay at zero.
 */
export const FACTORY_ARCH_TREE = {
  id: "factory-arch",
  layer: "tooling",
  root: "factory/arch",
  tsconfig: "factory/arch/tsconfig.json",
  // The build tsconfig excludes `*.test.ts` so `dist` stays production-only;
  // the analysis tree re-adds them through the S0 include mechanism, so T-1/T-2
  // and the test counts still see every test file.
  include: ["src/**/*.ts"],
  gate: "block",
  ranks: [],
  unrankedGroups: [
    {
      // The validator's root/name rule requires the name to be the root's
      // final segment, so the single group is named for its folder.
      name: "src",
      root: "factory/arch/src",
      targetGroup: "src",
      allowedImportRanks: [],
    },
  ],
  typeOnlyFamilies: [],
  contractFamilyRoots: [],
  conventions: CORE_CONVENTIONS,
} as const satisfies ArchTree;

/**
 * The cli tree: the package-shape migration's last tree. It keeps the neutral
 * conventions and gains the folder ranks C5 derived and C6 re-layered, so G2
 * enforces direction inside the package instead of staying silent on a single
 * unranked group. C7 promotes it to `block` at measured strict 0.
 */
export const CLI_TREE = {
  id: "cli",
  layer: "products",
  root: "packages/cli",
  tsconfig: "packages/cli/tsconfig.json",
  // C6 moved the two cross-cutting tests to `packages/cli/test` (T-2's only
  // correct home for a test with no unit that spans groups), so the analyzed set
  // has to keep them: `vitest` and this tree check them, not `tsc -p
  // tsconfig.json` (whose `include` stays `src/**/*.ts`, exactly like core and
  // mcp). This is the one `include` change in the slice and it WIDENS coverage —
  // the invariant list forbids narrowing or dodging, never adding a file.
  include: ["test/**/*.ts"],
  // C7: strict 0 on all 19 rules, 0 resolution errors, ranked; M-6 seed proof.
  gate: "block",
  ranks: CLI_RANKS,
  unrankedGroups: CLI_UNRANKED_GROUPS,
  typeOnlyFamilies: [],
  contractFamilyRoots: [],
  conventions: CORE_CONVENTIONS,
} as const satisfies ArchTree;

/** One package tree: its package id, layer, gate and any tree-relative include. */
interface ReportTreeSpec {
  readonly id: string;
  /** One of the registry's `treeLayers` ids. */
  readonly layer: string;
  /** Tree-root-relative globs; only a package with a `test/` folder needs one. */
  readonly include?: readonly string[];
  /** Defaults to `report`; a tree is promoted to `block` at measured strict 0. */
  readonly gate?: TreeGate;
}

/**
 * S3 rollout: every remaining workspace package is now a tree. The ids are the
 * data (the package name is also the tree id and its root's last segment); the
 * body is produced by `reportTree` so all ten trees share exactly one neutral
 * shape: one unranked `src` group, no families, and the `report` gate unless
 * that tree has earned `block`. `cli` left this list in C5: it has its own
 * `CLI_TREE` entry with the folder ranks that slice derived.
 *
 * `cli` is not in this list: it has its own `CLI_TREE` entry (above) with the
 * folder ranks C5/C6 derived. Of the generated trees only `mcp` has a
 * `packages/mcp/test` folder today (T-2 cross-cutting tests), so it alone needs
 * an `include` here; core's tree already includes its own, and `cli`'s include
 * sits on its `CLI_TREE` entry.
 */
const REPORT_PACKAGE_TREES = [
  { id: "authoring", layer: "surfaces", gate: "block" },
  { id: "create-flows", layer: "products" },
  { id: "dashboard", layer: "products" },
  // S4 fixes the tools front door and promotes mcp to the blocking gate.
  { id: "mcp", layer: "transport", include: ["test/**/*.ts"], gate: "block" },
  { id: "provider-claude", layer: "surfaces", gate: "block" },
  { id: "provider-codex", layer: "surfaces", gate: "block" },
  { id: "provider-gemini", layer: "surfaces", gate: "block" },
  { id: "provider-pi", layer: "surfaces", gate: "block" },
  { id: "sub-agents", layer: "products", gate: "block" },
  { id: "trailtest", layer: "surfaces", gate: "block" },
] as const satisfies readonly ReportTreeSpec[];

/**
 * Builds one package tree from the package id. The group name is the group
 * root's final segment (`src`), as the manifest validator requires; the tree
 * root is the package, so `tsconfig` and the analyzed set stay per-package.
 */
function reportTree(spec: ReportTreeSpec): ArchTree {
  const root = `packages/${spec.id}`;
  const tree: ArchTree = {
    id: spec.id,
    layer: spec.layer,
    root,
    tsconfig: `${root}/tsconfig.json`,
    gate: spec.gate ?? "report",
    ranks: [],
    unrankedGroups: [
      {
        name: "src",
        root: `${root}/src`,
        targetGroup: "src",
        allowedImportRanks: [],
      },
    ],
    typeOnlyFamilies: [],
    contractFamilyRoots: [],
    conventions: CORE_CONVENTIONS,
  };
  return spec.include === undefined ? tree : { ...tree, include: spec.include };
}

/**
 * The registry's tree order: core first, then the checker's own tree, then the
 * S3 report-only package trees. Order is the scorecard/SARIF/skill order, so
 * it stays stable. `cli` takes the slot its generated entry had in S3 — after
 * `authoring` — so C5 changes no tree's position.
 */
export const TREES = [
  CORE_TREE,
  FACTORY_ARCH_TREE,
  ...REPORT_PACKAGE_TREES.filter((spec) => spec.id === "authoring").map(reportTree),
  CLI_TREE,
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
  if (root === "" || entryPath === "" || entryPath === root) {
    return true;
  }
  const firstWildcard = entryPath.search(/[*?]/);
  if (firstWildcard === -1) {
    return false;
  }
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

/**
 * Merges the shared policy (rules, budgets, exemptions, demotion protocol,
 * default doc URI) with one tree's groups, conventions and families.
 *
 * This is the ONLY object `buildRuleGraph`, `runRules` and `buildTreeScorecard`
 * receive. It deliberately has the plain `ArchManifest` shape: it carries no
 * `trees`, no `gate`, and no coverage lists, so a rule cannot branch on the
 * registry.
 */
export function treeManifest(manifest: ArchManifest, tree: ArchTree): ArchManifest {
  return {
    ranks: tree.ranks,
    unrankedGroups: tree.unrankedGroups,
    typeOnlyFamilies: tree.typeOnlyFamilies,
    contractFamilyRoots: tree.contractFamilyRoots,
    docUri: tree.docUri ?? manifest.docUri,
    conventions: tree.conventions,
    rules: manifest.rules,
    ruleOrder: manifest.ruleOrder,
    budgets: manifest.budgets,
    exemptions: manifest.exemptions,
    demotionProtocol: manifest.demotionProtocol,
    demotions: manifest.demotions,
  };
}
