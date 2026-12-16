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

import type {
  ArchConventions,
  ConceptEntry,
  FactDeclaration,
  FolderLexicon,
  RankLayer,
  RuleHomeEntry,
  UnrankedGroup,
} from "./trees/trees.js";
import {
  type ArchTree,
  CORE_TREE,
  type CoverageExemption,
  type SourceOutOfScope,
  TEST_QUALITY_POLICY,
  TREE_LAYERS,
  TREES,
} from "./trees/trees.js";

// The rank and convention vocabulary lives with the tree bodies that use it:
// a tree module importing this file back would close an owner-folder cycle, so
// the dependency runs manifest → trees (through the front door) only. The names
// stay exported here because `manifest.js` is this vocabulary's established
// public surface.
export type {
  ArchConventions,
  ConceptEntry,
  FactDeclaration,
  FolderLexicon,
  FolderNameDeclaration,
  RankGroup,
  RankLevel,
  RuleHome,
  RuleHomeEntry,
} from "./trees/trees.js";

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
  | "V-6b"
  | "N-1"
  | "N-3"
  | "N-4"
  | "N-5"
  | "M-2"
  | "M-6"
  | "M-7"
  | "T-1"
  | "T-2"
  | "T-3";

/**
 * Strict rules that run ONCE over the whole package boundary (G9), never as a
 * per-tree `RuleFunction`. The classification lives beside `RuleId` so the
 * package rule, the pipeline, and the generated artifacts agree by type.
 */
export type RepoLevelRuleId = "G9";
export const REPO_LEVEL_RULE_IDS = ["G9"] as const satisfies readonly RepoLevelRuleId[];

/**
 * The closed T-3 check vocabulary. A `testQuality` declaration names one
 * check, so an exemption cannot silence a different finding on the same file.
 */
export type TestQualityCheck =
  | "test-no-assertion"
  | "test-tautology"
  | "test-no-production-call"
  | "test-empty-body";

/**
 * One declared T-3 exemption (anonymous-design §3.3: the V-10 discipline,
 * never a per-file magic comment). `finding` is required — a declaration
 * without an OI/BH id is rejected, and a blank one is itself a diagnostic —
 * and `expires` stops licensing once it is before the table's `reviewedOn`.
 */
export interface TestQualityDeclaration {
  /** The path the diagnostic names (project-root-relative, `/`-separated). */
  readonly path: string;
  readonly check: TestQualityCheck;
  readonly reason: string;
  /** An OI/BH id from `architecture/open-issues.md` or the bug hunt. */
  readonly finding: string;
  /** `YYYY-MM-DD`; the rule reads `reviewedOn`, never the wall clock. */
  readonly expires: string;
}

/**
 * The T-3 expiring allowlist. Structural exemptions (fixture roots,
 * `*.test-support.ts`, `*-fixtures.ts`) live in the rule as code and are
 * declared once; this table is only for a measured false positive, which is
 * why it is empty at green.
 */
export interface TestQualityPolicy {
  /** The policy review date declaration expiries are judged against. */
  readonly reviewedOn: string;
  readonly declarations: readonly TestQualityDeclaration[];
}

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

interface Exemption {
  readonly rule: RuleId;
  /** Repo-relative path that MUST resolve on disk; never a known violation. */
  readonly path: string;
  readonly reason: string;
}

/** A strict → report move recorded by the demotion protocol. */
interface DemotionRecord {
  readonly rule: RuleId;
  readonly from: "strict";
  readonly to: "report";
  /** Measured false-positive diagnostics behind the move. */
  readonly noiseCount: number;
  readonly reason: string;
  /** The visible, reviewed commit that made the move. */
  readonly reviewedCommit: string;
}

/**
 * One placement counter the scorecard summary deliberately does not compute.
 * The omission is policy, not an oversight: the summary block prints it, so a
 * missing metric is visible instead of quietly absent.
 */
interface OmittedPlacementCounter {
  /** The counter's name, as the block would have printed it. */
  readonly counter: string;
  readonly reason: string;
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
  /** The roster of cross-cutting concepts this tree owns (N-3). */
  readonly concepts: readonly ConceptEntry[];
  /** The durable facts this tree declares, with their writers and readers (N-5). */
  readonly facts: readonly FactDeclaration[];
  /** The six cross-cutting rule homes this tree declares (charter P3-D). */
  readonly ruleHomes: readonly RuleHomeEntry[];
  /**
   * The folder-name lexicon this tree declares (N-4), or undefined when the
   * tree has not opted in (only the core pilot declares one today). `terms`
   * license a basename exactly, `declarations` extend them under the V-10
   * expiring-allowlist discipline, and `extraMechanismNames` widens S-5's ban
   * list for the folder-name rule alone.
   */
  readonly folderLexicon?: FolderLexicon;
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
  /** T-3's expiring allowlist; empty at green (see `TestQualityPolicy`). */
  readonly testQuality: TestQualityPolicy;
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
  /**
   * The placement-doctrine counters (amendment §6) the scorecard summary
   * prints. Policy, not rule text: the block names the export denominator it
   * used and records every counter it omits, so a countable target is either
   * printed or explained. Nothing here can fail a run.
   */
  readonly placementCounters: {
    /** Printed with the block; the denominator behind `doors per 100 exports`. */
    readonly exportsDenominator: string;
    readonly omitted: readonly OmittedPlacementCounter[];
  };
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
 * Severity sets (rev 4 decision 1, S4 adds G9, PD1 promotes V-6b, PB18
 * promotes N-3 and N-4, W1-A adds report-only T-3/T-4, W8-B promotes T-3,
 * D5 promotes N-5 and removes T-4):
 * strict = G1, G2, G4, G5, G8, G9 (repo-level, once per invocation), S-5, S-6,
 * S-9, V-4, V-6, V-6b, N-1, N-3, N-4, N-5, M-6, T-1, T-2, T-3; report = G3,
 * G6; review = M-2, M-7, S-3. G7 is absent (knip owns it). D5 gave the two
 * genuinely multi-writer facts (prompt record and step output) one shared
 * writer seam each (`writePromptRecord`/`writeStepOutput` in
 * `run-store/artifacts/step-artifacts.ts`), narrowed N-5's artifact-literal
 * heuristic to exclude project config files, template placeholders and
 * declared-artifact suffix fragments, and removed T-4's unprovable-key
 * heuristic from the manifest altogether.
 * V-6b was report-only per the placement-doctrine amendment §3.2 until the
 * declaration-level tightening measured 0 violations; that is the promotion
 * condition, so it is strict. N-3 and N-4 were report-only per §3.3 and §6
 * until their backlogs measured 0 (every overlap merged or declared distinct;
 * every internal folder name licensed and the dead folder deleted), so both
 * are strict now. The report set that remains is the two rules with no
 * per-tree implementation: the G3 metric and the Biome-owned G6 pointer. N-4's
 * scope is still the core pilot: strictness changes the verdict, not the set
 * of trees that declare a lexicon.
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
  concepts: CORE_TREE.concepts,
  facts: CORE_TREE.facts ?? [],
  ruleHomes: CORE_TREE.ruleHomes ?? [],
  folderLexicon: CORE_TREE.folderLexicon,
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
    "V-6b",
    "N-1",
    "N-3",
    "N-4",
    "N-5",
    "M-2",
    "M-6",
    "M-7",
    "T-1",
    "T-2",
    "T-3",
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
    "V-6b": {
      severity: "strict",
      anchor: "§3.2 V-6b — a door owns its exports (placement-doctrine-amendment.md)",
      fix: "Declare the folder's public surface in its door, or delete the placeholder door: a door that only re-exports from outside its folder owns nothing.",
      notes:
        "Strict since PD1: the report-only backlog measured 0 violations once the declaration-level tightening landed, which is the amendment's §5 promotion condition. Declaration-level: re-export specifiers are followed transitively to the declaring module (max 16 hops), so a door that re-exports an in-folder sibling which itself re-exports outside is still a barrel. A chain that cannot be resolved or that cycles is a door-export-chain-unresolved diagnostic, never a pass. Declared exceptions: any door under `api/` (the S-3 seam is supposed to be pure re-exports), a package's `src/index.ts`, and a declared `<folder>.types.ts` family. A door that re-exports a declaration under its own folder does own those symbols, so a barrel over its own internals is not a violation.",
    },
    "N-1": {
      severity: "strict",
      anchor: "kebab-case files.",
      fix: "Rename the file to kebab-case and replace `types.ts`/`helpers.ts`/`constants.ts`/`utils.ts`/`index.ts` with an owner-named front door.",
    },
    "N-3": {
      severity: "strict",
      anchor: "§3.3 N-3 — one contract per concept (placement-doctrine-amendment.md)",
      fix: "Move the concept's declaration and constructor into its one roster owner and import it; delete the second contract or point it at the owner.",
      notes:
        "Strict since PB18: the glossary placements and the overlap resolutions landed, and the report measured 0 violations, which is the amendment's §5 promotion condition. Checks roster coverage (owner module and listed symbols), duplicate type names, and >=70% member overlap across modules (score = shared members / the larger type, printed in the diagnostic). A roster entry may declare a pair `distinctFrom` with its reason (the engine's graph vocabulary mirrors tree policy on purpose); that silences the one measured pair, and the declaration is reported stale once either type is gone or the overlap disappears, so it cannot outlive the distinction. Inline-literal restatement of a concept constructor is NOT detected: a sound check needs a type checker, and a property-name match would be a word match, so the rule skips it rather than approximating.",
    },
    "N-5": {
      severity: "strict",
      anchor: "N-5 — one writer per durable fact",
      fix: "Declare one writer and at least one reader for every durable fact; give each durable artifact exactly one fact and split directory facts into per-file facts.",
      notes:
        "Strict since D5: every durable fact names its single writer module and readers, every declared writer is a production module in the tree that contains a write primitive, every declared reader exists in the tree, every declared fact has a reader, every declared rule home exists as production source with its rule's owning symbols, and every durable artifact literal in production source matches a declared fact. The artifact-unowned literal heuristic only considers full artifact names: project manifests/toolchain and project config files (`package.json`, `tsconfig.json`, `jsconfig.json`, `config.json`, `config-local.json`) are not durable run artifacts, template placeholders (angle-bracket `<id>.json` or interpolation placeholders) are not concrete names, and a literal that is only a suffix of a declared artifact pattern (`.manifest.json` for `<runId>.manifest.json`) is a fragment. The prompt-record and step-output facts have one writer seam each (`writePromptRecord` and `writeStepOutput` in `run-store/artifacts/step-artifacts.ts`).",
    },
    "N-4": {
      severity: "strict",
      anchor: "§6 N-4 — the folder-name lexicon (placement-doctrine-amendment.md)",
      fix: "Rename the folder for the capability it owns, or declare the name deliberately with a finding id and an expiry.",
      notes:
        "Strict since PB18, and still the core pilot: the 41 reviewed capability names are licensed and the dead folder is deleted, so the report measured 0 violations. Scope stays the internal layer of a tree that declares a lexicon; strictness changes the verdict for those trees, not which trees opt in. A basename passes when it is a lexicon term, when a direct child folder is a lexicon term (a band/group name), or when a per-folder declaration licenses it. Mechanism words (S-5's ban list plus `shared` and `types`) are reported even when declared, unless the declaration carries a finding id. A declaration expires against the lexicon's `reviewedOn` date, so the rule never reads the wall clock. The hint is a case/prefix/substring match: a hint, not a decision.",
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
    "T-3": {
      severity: "strict",
      anchor: "T-3 — a test that cannot fail",
      fix: "Assert the production behavior the test claims to prove (or delete the placeholder and cite the test that does), and exercise a production module.",
      notes:
        "Strict since W8-B: the mechanical checks block (no assertion call, a value asserted against itself, an empty it/test body; two identically-called functions are the determinism idiom, not a tautology). T-3c's no-production-edge heuristic is exempted per file through the declared allowlist where a test legitimately proves repository content, subprocess behavior, or shared test support instead of a production import. Assertion vocabulary is closed: a call whose callee is `expect`, `assert`/`assert.*`, or `strictEqual`/`deepEqual`/`deepStrictEqual`/`equal`. Structural exemptions are code, declared once: fixture subtrees, `*.test-support.ts` and `*-fixtures.ts`. A per-file exemption needs a `testQuality` declaration with an OI/BH `finding` and an `expires` date, and an invalid or expired declaration is itself a diagnostic.",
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

  // T-3's allowlist lives with the shared tree bodies so this file stays
  // under the Biome file-line cap; the comments and entries are pinned there.
  testQuality: TEST_QUALITY_POLICY,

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

  // The placement-doctrine counters (amendment §6) are a report block, never a
  // rule: the summary prints what it can measure cheaply from the tree the run
  // already analyzed, and names the rest instead of hiding it. `exports` is a
  // direct-export count (one AST pass over production files; `export *`
  // barrels are not expanded) rather than a type-checked symbol table, so the
  // ratio stays cheap and deterministic. The dead-surface pair needs knip,
  // whose lane is its own exclusive `--dead-code` mode; running a subprocess
  // or reading another run's artifact from the summary would make the block
  // non-deterministic, so it is omitted here and measured there.
  placementCounters: {
    exportsDenominator:
      "named exports each production file declares or lists in an export clause (`export *` not expanded)",
    omitted: [
      {
        counter: "test-only exports / internal dead exports",
        reason:
          "the knip lane measures these in its own `--dead-code` mode (mutually exclusive with `--report`/`--check`; it spawns knip), so run `pnpm arch:check --dead-code --report` for those counts",
      },
    ],
  },

  // D2 scope: every workspace package is either a tree or recorded here with a
  // reason. S3 retired the last deferral: all thirteen packages are trees, so
  // the real set is deliberately empty. The exemption mechanism and its
  // validator stay (a temporary fixture test still exercises them); a new
  // package without a tree still fails the coverage guard in every mode
  // (exit 2), so it cannot be silent.
  coverageExemptions: [] as readonly CoverageExemption[],

  // D2 records the non-source surfaces instead of silently ignoring them. The
  // per-tree file-set check consults this list; entries outside every tree root
  // are documentary records for the same scope decision. The dashboard's
  // `.svelte` SFCs left this list in PF9 S2: its tree now declares the
  // `svelte` component adapter, so a component is resolved, parsed and counted
  // (an unimported one fails coverage) instead of being recorded as unseen.
  sourceOutOfScope: [
    {
      path: "scripts/**",
      reason:
        "Pre-install entry points run before `pnpm install`; `node:` imports only, not package source.",
    },
    {
      path: "vitest.shared.ts",
      reason:
        "Shared test-runner base config imported by every package; toolchain, not analyzed source.",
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
      path: "packages/dashboard/vitest.config.ts",
      reason: "Package test-runner config; toolchain, not analyzed source.",
    },
    {
      path: "packages/mcp/vitest.config.ts",
      reason: "Package test-runner config; toolchain, not analyzed source.",
    },
    {
      path: "packages/provider-claude/vitest.config.ts",
      reason: "Package test-runner config; toolchain, not analyzed source.",
    },
    {
      path: "packages/provider-codex/vitest.config.ts",
      reason: "Package test-runner config; toolchain, not analyzed source.",
    },
    {
      path: "packages/provider-gemini/vitest.config.ts",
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
      path: "packages/trailtest/vitest.config.ts",
      reason: "Package test-runner config; toolchain, not analyzed source.",
    },
    {
      path: "factory/arch/vitest.config.ts",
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
  ],
} as const satisfies ArchRegistry);

/**
 * Merges the shared policy (rules, budgets, exemptions, demotion protocol,
 * default doc URI) with one tree's groups, conventions and families.
 *
 * This is the ONLY object `buildRuleGraph`, `runRules` and `buildTreeScorecard`
 * receive. It deliberately has the plain `ArchManifest` shape: it carries no
 * `trees`, no `gate`, and no coverage lists, so a rule cannot branch on the
 * registry.
 *
 * It lives here, beside the shared policy it merges in, because a tree module
 * importing this file's `ArchManifest` back would close an owner-folder cycle
 * between `arch/` and `arch/trees/`.
 */
export function treeManifest(manifest: ArchManifest, tree: ArchTree): ArchManifest {
  return {
    ranks: tree.ranks,
    unrankedGroups: tree.unrankedGroups,
    dispatchers: tree.dispatchers ?? [],
    typeOnlyFamilies: tree.typeOnlyFamilies,
    contractFamilyRoots: tree.contractFamilyRoots,
    concepts: tree.concepts ?? [],
    facts: tree.facts ?? [],
    ruleHomes: tree.ruleHomes ?? [],
    folderLexicon: tree.folderLexicon,
    docUri: tree.docUri ?? manifest.docUri,
    conventions: tree.conventions,
    rules: manifest.rules,
    ruleOrder: manifest.ruleOrder,
    budgets: manifest.budgets,
    exemptions: manifest.exemptions,
    testQuality: manifest.testQuality,
    demotionProtocol: manifest.demotionProtocol,
    demotions: manifest.demotions,
  };
}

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
