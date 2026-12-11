/**
 * The architecture checker's shared policy registry.
 *
 * The engine (Story 104+) is product code: it must contain zero repository
 * strings. Everything project-specific — the tree list, ranks and their folder
 * roots, rule severities, doc anchors, one-line fix recipes, budgets,
 * exemptions, declared type-only families, and the demotion log — lives here
 * or in the sibling `trees.ts`, which owns the per-tree body.
 *
 * Normative source: `viking://resources/trailstep/docs/architecture/codebase-architecture.md`
 * (§2.2 scorecard, §8.1 ranks, §10 tests, and the rule sections), as amended by
 * Story 102 (`rule-amendments-strict.md`).
 *
 * Current-tree note (parent work order §13.2): S1b renamed every group to its
 * shipped folder name, so the validator's root/name rule holds. `docGroups`
 * and `targetGroup` keep the §8.1 normative names visible: the provider
 * folders (`manifests`, `targeting`, `cli-runtime`, `mcp-config`) still share
 * the `providers` target group, and the single `execution` group replaces the
 * former `runtime` + `agent-execution` pair. `evidence` is a real rank-3
 * group: its shipped folder is the group root, and the `execution ↮ evidence`
 * forbidden pair is measured on the real tree, not just in fixtures.
 *
 * G5's budget has two classes (owner folder 8, band root 12): a band root is
 * any declared group root above, so the class is derived from this manifest
 * and never from a hardcoded folder list.
 */

import {
  type ArchTree,
  CORE_TREE,
  type CoverageExemption,
  type SourceOutOfScope,
  TREE_LAYERS,
  TREES,
} from "./trees.js";

/** How a rule is enforced. `review` rules have no checker implementation. */
export type RuleSeverity = "strict" | "report" | "review";

/**
 * Every rule the checker owns, exactly once. `G7` is deliberately absent:
 * knip owns dead exports (parent §7.1). G6 is present only to carry its
 * Biome-owner pointer and the 600-line budget into `arch:explain`.
 */
export type RuleId =
  | "G1"
  | "G2"
  | "G3"
  | "G4"
  | "G5"
  | "G6"
  | "G8"
  | "G9"
  | "S-3"
  | "S-5"
  | "S-6"
  | "S-9"
  | "V-4"
  | "V-6"
  | "N-1"
  | "M-2"
  | "M-6"
  | "M-7"
  | "T-1"
  | "T-2";

/**
 * One folder-rank number. Deliberately NOT a closed union: a project's folder
 * ladder grows by declaring another rank. Validation (not the type) enforces a
 * non-negative integer, strictly ascending in the declared order. Tree layers
 * are a separate named scale and never share this type.
 */
export type RankLevel = number;

/**
 * Strict rules that run ONCE over the whole package boundary (G9), never as a
 * per-tree `RuleFunction`. The classification lives beside `RuleId` so the
 * package rule, the pipeline, and the generated artifacts agree by type.
 */
export type RepoLevelRuleId = "G9";
export const REPO_LEVEL_RULE_IDS = ["G9"] as const satisfies readonly RepoLevelRuleId[];

/**
 * The group-name vocabulary. It is a validated string rather than a closed
 * union so a new tree (a package outside `packages/core`) can declare its own
 * groups without a cast. `manifestProblems` is the validator: names must be
 * non-empty kebab-case, each group's root must end in its name, and every
 * `targetGroup` must be declared by that tree's `docGroups` or an unranked
 * group. The type deliberately stays open; the runtime stays closed.
 */
export type CurrentGroupName = string;

/** The normative group names declared by amended §8.1; same validated vocabulary. */
export type TargetGroupName = string;

/** One rule's severity, doc anchor, and one-line fix recipe. */
export interface RuleSpec {
  readonly severity: RuleSeverity;
  /** A heading or rule ID as it appears verbatim in the amended architecture doc. */
  readonly anchor: string;
  /** One line, imperative: what the author does to fix a violation. */
  readonly fix: string;
  /** Set when a different tool owns the rule; the checker only reports it. */
  readonly owner?: "biome";
  /** Extra context for `arch:explain`; never rule prose. */
  readonly notes?: string;
}

/** A group folder and the §8.1 group it becomes after W6. */
export interface RankGroup {
  readonly name: CurrentGroupName;
  /** Repo-relative path, always `/`-separated (manifest rule). */
  readonly root: string;
  readonly targetGroup: TargetGroupName;
}

/**
 * Two §8.1 groups in the same rank that may not import each other, in EITHER
 * direction. The pair is unordered: `{ from: "execution", to: "evidence" }`
 * forbids `execution → evidence` and `evidence → execution` alike.
 *
 * This is manifest data, not a G2 special case: §8.1 gives rank 2
 * (`providers`, `run-store`) "May import 0–1" and rank 3 (`execution`,
 * `evidence`) "May import 0–2", and calls out `execution ↮ evidence` —
 * "never, in either direction" / "the write path never imports the read path".
 * Rank 0 is deliberately NOT a forbidden pair: `contracts → json` is legal and
 * `json → contracts` is forbidden by the layer order alone.
 */
export interface ForbiddenPeerPair {
  readonly from: TargetGroupName;
  readonly to: TargetGroupName;
}

export interface RankLayer {
  /**
   * The folder ladder's rank (non-negative, ascending). G2's layer index comes
   * from the flattened `docGroups`, not from this number, so the two scales stay
   * independent.
   */
  readonly rank: RankLevel;
  /**
   * The §8.1 groups occupying this rank (the W6 target names), in layer order.
   * Concatenated across ranks this is the G2 layer list (parent §13.2): every
   * import must point to a group that appears earlier in it. Rank 0 is
   * `json, contracts`, so the one-way edge needs no peer-import exception.
   */
  readonly docGroups: readonly TargetGroupName[];
  /**
   * Same-rank target groups closed to each other in both directions (§8.1).
   * Every entry must name two distinct `docGroups` of this rank; an empty list
   * is correct for a rank with one group (rank 1) or a sanctioned peer edge
   * (rank 0).
   */
  readonly forbiddenPeers: readonly ForbiddenPeerPair[];
  /** Current folders mapped to their target groups; order mirrors `docGroups`. */
  readonly groups: readonly RankGroup[];
}

/**
 * A group §8.1 leaves unranked: it is a leaf that may only import the listed
 * ranks. Today that is `deprecations` (may import rank 0, imported by nobody).
 */
export interface UnrankedGroup {
  readonly name: CurrentGroupName;
  readonly root: string;
  readonly targetGroup: TargetGroupName;
  readonly allowedImportRanks: readonly RankLevel[];
}

export interface Exemption {
  readonly rule: RuleId;
  /** Repo-relative path that MUST resolve on disk; never a known violation. */
  readonly path: string;
  readonly reason: string;
}

/**
 * Data the rule layer would otherwise have to hard-code: role folder names
 * (`internal`, `api`), the test convention, folder-shape budgets, and the
 * label for the package-root bucket in the scorecard.
 *
 * These are repo conventions, not repo paths: the manifest is the one place a
 * project name may appear. Rule and engine sources stay free of either.
 */
export interface ArchConventions {
  /** The layer folder whose files may not read the public surface (S-6) or ambient env (M-6). */
  readonly internalFolder: string;
  /** The package's public-surface folder; not an owner folder for G8/V-6. */
  readonly publicSurfaceFolder: string;
  /** Cross-cutting tests live in `<package>/<this>/` (T-2). */
  readonly crossCuttingTestFolder: string;
  readonly testSuffix: string;
  /** The declared type-only family front-door suffix (V-6/G8). */
  readonly typeOnlySuffix: string;
  /**
   * The schema-file suffix (`<stem>.schema.ts`). T-1/T-2 resolve it as a unit
   * kind: a test colocated with an owner's schema is a unit test (doc T-1).
   */
  readonly schemaSuffix: string;
  /** Folder names whose subtrees are fixtures, not production shapes. */
  readonly fixtureFolderNames: readonly string[];
  /** Folder names that name a technical role instead of a capability (S-5). */
  readonly bannedFolderNames: readonly string[];
  /** Basenames banned below the package root (N-1). */
  readonly reservedFilenames: readonly string[];
  /** V-4: this many same-prefix files in one folder means a folder is missing. */
  readonly repeatedPrefixThreshold: number;
  /** G4 scorecard metric: folder depth below the package root, pre-exemption. */
  readonly ncaCandidateDepth: number;
  /** G4 scorecard metric: the label for files directly at the package root. */
  readonly packageRootBucket: string;
}

/** A strict → report move recorded by the demotion protocol. */
export interface DemotionRecord {
  readonly rule: RuleId;
  readonly from: "strict";
  readonly to: "report";
  /** Measured false-positive diagnostics behind the move. */
  readonly noiseCount: number;
  readonly reason: string;
  /** The visible, reviewed commit that made the move. */
  readonly reviewedCommit: string;
}

export interface ArchManifest {
  readonly ranks: readonly RankLayer[];
  readonly unrankedGroups: readonly UnrankedGroup[];
  /**
   * Declared dispatcher folders, merged per tree by `treeManifest()`. A cycle
   * is accepted only when removing one declared dispatcher's incident edges
   * leaves no cycle among the original members; the metric records every
   * accepted construct (and every stale declaration with `spokes: 0`).
   */
  readonly dispatchers: readonly string[];
  /**
   * MATERIALIZED type-only families: the owner folder exists and its
   * `<folder>.types.ts` front door already exists (validated). V-6 accepts the
   * door and G8 treats it as the only legal import target.
   *
   * W6 OBLIGATION: every `contractFamilyRoots` folder moves here in the SAME
   * commit that creates its `<folder>.types.ts` door and rewrites its imports.
   * The two lists stay disjoint (validated), so a folder has exactly one family
   * declaration — there is no duplicate family list. W6 has now satisfied it
   * for every declared family, so the pending list is empty.
   */
  readonly typeOnlyFamilies: readonly string[];
  /**
   * PENDING contract-family folders whose TARGET front door is
   * `<folder>.types.ts` (amended §13.2 file map and Appendix D: `shapes`,
   * `events`, `process`, `agents`), but whose door does not exist yet. V-6 names
   * that target door (red by design); G8 accepts it as the expected name so a
   * post-W6 import of the sanctioned door is not a reach-in.
   *
   * `evidence` is NOT here: its target door is `evidence.ts` (a runtime value),
   * like `json.ts` and `failures.ts`. A `contracts/agents` caveat is recorded
   * at the entry itself.
   */
  readonly contractFamilyRoots: readonly string[];
  /** The normative document every diagnostic cites (rendered/JSON `doc`). */
  readonly docUri: string;
  /**
   * The folder/file vocabulary the rule layer needs (Story 105). Rules carry
   * no repository strings; every name, suffix, and threshold below is data.
   * The engine does not consume this block; the rule layer does.
   */
  readonly conventions: ArchConventions;
  readonly rules: Readonly<Record<RuleId, RuleSpec>>;
  /** The rule table's own enumeration: ordering for explain/skill generation. */
  readonly ruleOrder: readonly RuleId[];
  readonly budgets: {
    /** G5's two folder classes: an owner folder and a declared band root. */
    readonly folderWidth: {
      readonly owner: { readonly gate: number };
      readonly bandRoot: { readonly gate: number };
    };
    readonly fileLines: {
      readonly limit: number;
      /** Biome owns this budget; the checker records it for `arch:explain` only. */
      readonly owner: "biome";
      readonly biomeRule: string;
    };
  };
  readonly exemptions: readonly Exemption[];
  readonly demotionProtocol: {
    /** Minimum false-positive diagnostics before a demotion is admissible. */
    readonly minimumNoiseCount: number;
    readonly requiresReviewedCommit: true;
    readonly requiresScorecardTelemetry: true;
  };
  readonly demotions: readonly DemotionRecord[];
}

/**
 * The registry: the shared policy plus the tree list and the recorded
 * out-of-scope surfaces. The engine and the rules receive an `ArchManifest`
 * from `treeManifest()`, never this type — a rule cannot branch on the
 * registry. The top-level group fields mirror the core tree for the remaining
 * core-scoped surface (`--explain`) and the engine's golden tests.
 */
export interface ArchRegistry extends ArchManifest {
  /**
   * The project's package layers, ordered low → high. This is configuration:
   * the rule layer reads the order and never a count or a known id. Folder
   * ranks are a separate scale.
   */
  readonly treeLayers: readonly string[];
  readonly trees: readonly ArchTree[];
  /** Workspace packages deliberately outside every tree, each with a reason. */
  readonly coverageExemptions: readonly CoverageExemption[];
  /** Non-source surfaces recorded as outside the analyzed set, with reasons. */
  readonly sourceOutOfScope: readonly SourceOutOfScope[];
}

/**
 * The registry: the shared rule table, budgets, exemptions and demotion
 * protocol, plus one entry per analyzed tree (see `trees.ts`).
 *
 * The top-level group fields are the core tree's values, kept as the
 * compatibility surface for `arch:explain` and the engine's golden tests.
 * `treeManifest(manifest, tree)` is the per-tree object the rules
 * receive; it is the only path by which a rule sees tree data.
 *
 * Severity sets (rev 4 decision 1, S4 adds G9): strict = G1, G2, G4, G5, G8,
 * G9 (repo-level, once per invocation), S-5, S-6, S-9, V-4, V-6, N-1, M-6,
 * T-1, T-2; report = G3, G6; review = M-2, M-7, S-3. G7 is absent (knip owns
 * it).
 */
export const manifest = deepFreeze({
  // D8: package layers are project data (low → high). Each tree names one by
  // id; no rule may hardcode a count, an id, or a package name.
  treeLayers: TREE_LAYERS,

  // S3: every workspace package is a tree. S4 promotes mcp to the blocking
  // gate; every other package tree stays report-only. The list lives in
  // `trees.ts` so the registry and the generated skill cannot disagree.
  trees: TREES,

  // The core tree's body, exposed at the top level for the S0 pre-tree CLI
  // surfaces. These are the SAME objects as `CORE_TREE`'s (no copies), so the
  // registry and the compatibility surface cannot drift.
  ranks: CORE_TREE.ranks,
  unrankedGroups: CORE_TREE.unrankedGroups,
  // The core tree declares no dispatchers; `treeManifest()` defaults the
  // per-tree field, so this top-level value is the same explicit empty list.
  dispatchers: [],
  typeOnlyFamilies: CORE_TREE.typeOnlyFamilies,
  contractFamilyRoots: CORE_TREE.contractFamilyRoots,
  conventions: CORE_TREE.conventions,

  docUri: "viking://resources/trailstep/docs/architecture/codebase-architecture.md",

  ruleOrder: [
    "G1",
    "G2",
    "G3",
    "G4",
    "G5",
    "G6",
    "G8",
    "G9",
    "S-3",
    "S-5",
    "S-6",
    "S-9",
    "V-4",
    "V-6",
    "N-1",
    "M-2",
    "M-6",
    "M-7",
    "T-1",
    "T-2",
  ],

  rules: {
    G1: {
      severity: "strict",
      anchor: "G1 | Group cycles",
      fix: "Break the cycle: remove the edge that closes the loop, or move the shared shape to the lower-ranked group or nearest common ancestor.",
    },
    G2: {
      severity: "strict",
      anchor: "G2 | Upward imports",
      fix: "Remove the upward edge; if a lower rank needs the shape, it belongs at rank 0 (`json` or `contracts`).",
      notes:
        "Layer order is the flattened `docGroups` (parent §13.2): rank 0 is `json, contracts`, so `json → contracts` is upward and `contracts → json` is the only legal rank-0 direction. Each rank's `forbiddenPeers` also closes the band: rank 2 `providers`/`run-store` and rank 3 `execution`/`evidence` may not import each other in either direction (§8.1).",
    },
    G3: {
      severity: "report",
      anchor: "G3 | Cross-group imports",
      fix: "Keep every cross-group edge pointing downward; the report is a trend, not a pass/fail list.",
    },
    G4: {
      severity: "strict",
      anchor: "G4 | NCA violations",
      fix: "Move the shared behavior to the parent as its own capability, or expose it through the owner's front door; G4 applies only to folders below a group root (top-level groups are G2/G3/G8 cases), and a parent barrel is not a remedy.",
    },
    G5: {
      severity: "strict",
      anchor: "G5 | Max folder width",
      fix: "Split the folder by flow until it has at most 8 logical children (owner folder) or 12 (band root); colocated tests never count.",
    },
    G6: {
      severity: "report",
      anchor: "G6 | Max file size",
      fix: "Split the file; Biome owns the 600-line cap (tests and fixtures are exempt).",
      owner: "biome",
      notes:
        "Recorded for `arch:explain` only. Biome `style/noExcessiveLinesPerFile` enforces 600 lines; the checker does not duplicate it.",
    },
    G8: {
      severity: "strict",
      anchor: "G8 | Reach-ins",
      fix: "Import the owner's front door (`<owner>.ts`, or `<owner>.types.ts` for a declared type-only family), not a private sibling.",
    },
    G9: {
      severity: "strict",
      anchor: "G9 | Package dependencies point down the layer order",
      fix: "Make every package dependency point to a strictly lower tree layer, import only the package root, and declare every workspace package the source imports.",
      notes:
        "Repo-level: evaluated once per invocation over every tree package's package.json and source specifiers, never per tree. Production dependencies/peerDependencies and production source imports form layering edges; dev-only edges never constrain layering. Deep package subpaths are always violations. Undeclared is a production import (value or type) without a dependencies/peerDependencies declaration; test files may use devDependencies.",
    },
    "S-3": {
      severity: "review",
      anchor: "files are either pure type re-exports or thin wrappers over an",
      fix: "Keep `api/` to pure type re-exports or thin wrappers; move logic and module state into the owning internal front door.",
    },
    "S-5": {
      severity: "strict",
      anchor: "Every direct child of `internal/` names a capability",
      fix: "Rename the folder for its capability, adapter, dependency layer, or store; `utils`/`helpers`/`common`/`misc`/`lib` are banned.",
    },
    "S-6": {
      severity: "strict",
      anchor: "Nothing under `internal/` may import from `api/`",
      fix: "Move the shared shape into `internal/`; `api/` may import `internal/`, never the reverse.",
    },
    "S-9": {
      severity: "strict",
      anchor: "A folder with exactly one child that is itself a folder, and no files, is a",
      fix: "Fold the single-child folder up unless its name carries a real distinction.",
    },
    "V-4": {
      severity: "strict",
      anchor: "Repeated filename prefixes are a missing folder.",
      fix: "Create the missing folder and move the three same-prefix files into it.",
    },
    "V-6": {
      severity: "strict",
      anchor: "Every module-like folder has one obvious front door",
      fix: "Add `<folder>/<folder>.ts` (or a declared `<folder>.types.ts`) as the folder's front door.",
    },
    "N-1": {
      severity: "strict",
      anchor: "kebab-case files.",
      fix: "Rename the file to kebab-case and replace `types.ts`/`helpers.ts`/`constants.ts`/`utils.ts`/`index.ts` with an owner-named front door.",
    },
    "M-2": {
      severity: "review",
      anchor: "A boolean parameter in a public signature is a defect.",
      fix: "Replace the boolean parameter with two front doors or a discriminated union the module decides.",
    },
    "M-6": {
      severity: "strict",
      anchor: "Externals are parameters, never ambient",
      fix: "Pass the filesystem, clock, cwd, env, spawn, exit, or stdio in as a parameter instead of reading it ambiently.",
    },
    "M-7": {
      severity: "review",
      anchor: "No mutable module-level singletons under `internal/`",
      fix: "Pass the registry, store, or context in; remove the mutable module-level singleton.",
    },
    "T-1": {
      severity: "strict",
      anchor: "Unit tests are colocated",
      fix: "Move the test beside its unit as `foo.test.ts`, or move a cross-cutting test to `packages/<pkg>/test/` per T-2.",
    },
    "T-2": {
      severity: "strict",
      anchor: "Cross-cutting tests (CLI subprocess, MCP transport, end-to-end runs) live in",
      fix: "Move CLI/MCP/end-to-end tests to `packages/<pkg>/test/`; there is no third location.",
    },
  },

  budgets: {
    // G5 measures LOGICAL children: a production file or subfolder is one
    // child, and colocated tests never add a child. T-1 requires a test beside
    // every unit, so counting them would penalize the required shape; the
    // scorecard reports their count separately. The band root (a declared group
    // root) gets the wider gate because it is the §8.1 boundary itself.
    folderWidth: {
      owner: { gate: 8 },
      bandRoot: { gate: 12 },
    },
    fileLines: {
      limit: 600,
      owner: "biome",
      biomeRule: "style/noExcessiveLinesPerFile",
    },
  },

  // Empty at green. An exemption is a documented semantic exception with a
  // reason, never measured migration debt (that is the demotion protocol), and
  // never a known violation. The dashboard's documented api/internal exception
  // (§3.2 D) is encoded by the rules themselves (`internal/` scoping, core-only
  // ranks), so it needs no path exemption.
  exemptions: [],

  demotionProtocol: {
    // Demotion is the only shaving mechanism (parent rev 4 decision 2). A rule
    // moves strict → report only by a visible, reviewed commit that cites
    // per-rule noise counts from scorecard telemetry. The threshold is
    // deliberately high so one noisy PR cannot demote a rule:
    //   - at least `minimumNoiseCount` measured false-positive diagnostics;
    //   - a one-line reason in the demotion record;
    //   - a reviewed commit hash (never a silent or baseline edit).
    minimumNoiseCount: 10,
    requiresReviewedCommit: true,
    requiresScorecardTelemetry: true,
  },

  // Empty at green. Add a record only by following `demotionProtocol`.
  demotions: [],

  // D2 scope: every workspace package is either a tree or recorded here with a
  // reason. S3 retired the last deferral: all thirteen packages are trees, so
  // the real set is deliberately empty. The exemption mechanism and its
  // validator stay (a temporary fixture test still exercises them); a new
  // package without a tree still fails the coverage guard in every mode
  // (exit 2), so it cannot be silent.
  coverageExemptions: [] as readonly CoverageExemption[],

  // D2 records the non-source surfaces instead of silently ignoring them. The
  // per-tree file-set check consults this list; entries outside every tree root
  // are documentary records for the same scope decision.
  sourceOutOfScope: [
    {
      path: "scripts/**",
      reason:
        "Pre-install entry points run before `pnpm install`; `node:` imports only, not package source.",
    },
    {
      path: "vitest.config.ts",
      reason: "Root test-runner config; toolchain, not analyzed source.",
    },
    {
      path: "packages/core/vitest.config.ts",
      reason: "Package test-runner config; toolchain, not analyzed source.",
    },
    {
      path: "packages/authoring/vitest.config.ts",
      reason: "Package test-runner config; toolchain, not analyzed source.",
    },
    {
      path: "packages/cli/vitest.config.ts",
      reason: "Package test-runner config; toolchain, not analyzed source.",
    },
    {
      path: "packages/create-flows/vitest.config.ts",
      reason: "Package test-runner config; toolchain, not analyzed source.",
    },
    {
      path: "packages/provider-pi/vitest.config.ts",
      reason: "Package test-runner config; toolchain, not analyzed source.",
    },
    {
      path: "packages/sub-agents/vitest.config.ts",
      reason: "Package test-runner config; toolchain, not analyzed source.",
    },
    {
      path: "factory/arch/launch.mjs",
      reason:
        "Node launcher shim for the committed TS loader; a `.mjs` script, outside the source extensions.",
    },
    {
      path: "factory/arch/typescript-loader.mjs",
      reason: "Node module-resolution hook; a `.mjs` script, outside the source extensions.",
    },
    {
      path: "packages/dashboard/**/*.svelte",
      reason: "Svelte SFCs need the language-adapter slice; recorded, not silently skipped.",
    },
  ],
} as const satisfies ArchRegistry);

/**
 * Recursively freezes a plain data object so a caller cannot mutate the
 * manifest at runtime (the `as const satisfies` contract already makes every
 * field readonly at compile time).
 */
function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const nested of Object.values(value as Record<string, unknown>)) {
      deepFreeze(nested);
    }
  }
  return value;
}
