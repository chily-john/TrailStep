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
 * Rollout note: `gate` is rollout metadata only. In S0 every tree is `report`;
 * `--check`/`--changed` still analyze only the core tree. Tree-aware gating is
 * S1. Severity never moves through `gate` — that is the `DemotionRecord` path.
 */

import path from "node:path";
import type { ArchConventions, ArchManifest, RankLayer, UnrankedGroup } from "./manifest.js";

/** How a tree participates in the blocking gates. Rollout-only; never severity. */
export type TreeGate = "report" | "block";

/** One analyzed tree. The body fields are trimmed to just this tree's policy. */
export interface ArchTree {
  /** Stable id used by the scorecard, SARIF, and the generated skill. */
  readonly id: string;
  /** Repo-relative package root (`packages/core`, `factory/arch`). */
  readonly root: string;
  /** Repo-relative tsconfig; defaults to `<root>/tsconfig.json`. */
  readonly tsconfig?: string;
  /** Tree-root-relative globs added to the analyzed file set beyond the tsconfig. */
  readonly include?: readonly string[];
  /** Tree-root-relative globs excluded from the analyzed file set. */
  readonly exclude?: readonly string[];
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
  root: "packages/core",
  tsconfig: "packages/core/tsconfig.json",
  // D4: `packages/core/test` is cross-cutting tests in a separate folder (T-2);
  // the include glob is what brings them into coverage.
  include: ["test/**/*.ts"],
  // `vitest.config.ts` is toolchain, not package source; sourceOutOfScope in
  // the registry records it with a reason instead of silently ignoring it.
  gate: "report",
  ranks: CORE_RANKS,
  unrankedGroups: CORE_UNRANKED_GROUPS,
  typeOnlyFamilies: CORE_TYPE_ONLY_FAMILIES,
  contractFamilyRoots: CORE_CONTRACT_FAMILY_ROOTS,
  conventions: CORE_CONVENTIONS,
} as const satisfies ArchTree;

/**
 * The checker's own tree: one unranked group rooted at its `src`, neutral
 * conventions, no families. It carries its findings in `report` mode; S2 fixes
 * its shape and promotes it after the portable-package split.
 */
export const FACTORY_ARCH_TREE = {
  id: "factory-arch",
  root: "factory/arch",
  tsconfig: "factory/arch/tsconfig.json",
  gate: "report",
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

/** The registry's tree order: core first, then the checker's own tree. */
export const TREES = [CORE_TREE, FACTORY_ARCH_TREE] as const;

/** The one tree `--check`/`--changed` analyze in S0 (tree-aware is S1). */
export const CORE_TREE_ID = "core";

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
  return (tree.exclude ?? []).map((glob) => path.posix.join(tree.root, glob));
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
