/**
 * The multi-tree registry's vocabulary: the tree/registry shapes, the package
 * layer ladder and the coverage-policy constants every tree entry shares.
 *
 * The registry is split by owner because the single file outgrew the 600-line
 * budget: `core-trees.ts` owns the core and checker bodies, `cli-tree.ts` and
 * `create-flows-tree.ts` their measured rank ladders, `report-trees.ts` the
 * generated package trees, and `registry.ts` the assembled list plus the policy
 * validators. `trees/trees.ts` is the folder's front door and re-exports what
 * `arch/trees.ts` exported before the split, plus the rank/convention vocabulary
 * the parent reads through that door.
 *
 * A tree is a folder (`root`) plus an id. `tsconfig` is an optional toolchain
 * detail that defaults to `<root>/tsconfig.json`; coverage is computed from the
 * filesystem under `root` using `sourceExtensions`, never from tsconfig
 * membership. `include`/`exclude` globs are tree-root-relative and extend the
 * analyzed file set beyond the tsconfig.
 *
 * `manifest.ts` keeps the shared rule table, budgets, exemptions, demotion
 * protocol and default doc URI: `treeManifest()` merges them with one tree's
 * body into the one object the engine and the rules consume, so no rule learns
 * that a registry exists.
 *
 * Rollout note: `gate` is rollout metadata only. Core is the historical
 * blocking baseline (`block`); factory-arch and mcp were promoted by their own
 * slices, and the remaining package trees start in `report` until their rollout
 * promotes them. Severity never moves through `gate` — that is the
 * `DemotionRecord` path.
 */

/** How a tree participates in the blocking gates. Rollout-only; never severity. */
export type TreeGate = "report" | "block";

/**
 * Where a glossary concept's declared home stands today (N-3). `aligned` means
 * the owner module is the module that already declares it; `needs-move` means a
 * direction-legal move is required; `unowned` means no module owns it yet.
 */
type ConceptStatus = "aligned" | "needs-move" | "unowned";

/**
 * One pair of type names a tree declares deliberately distinct (N-3).
 *
 * The duplicate-shape check compares member names only, so a pair that is
 * structurally parallel on purpose scores as a duplicate. Declaring the pair
 * with its reason is how the roster answers that: the pair stops being
 * reported, and the reason is what a reviewer reads instead of a score.
 * `types` is unordered — the rule keys the pair by its sorted names.
 */
interface DistinctTypePair {
  /** Exactly two exported type names declared in this tree. */
  readonly types: readonly [string, string];
  /** Why merging them would be wrong; one line, no restated score. */
  readonly reason: string;
}

/**
 * One cross-cutting concept's declared home (placement-doctrine amendment §2).
 * The roster is manifest data: N-3 checks it, `arch:explain` renders it, and the
 * generated skill's placement map is derived from it. `ownerPath` is null only
 * for `unowned`; `targetPath` is the fix pass's destination for `needs-move`.
 */
export interface ConceptEntry {
  readonly concept: string;
  /** Repo-relative module that declares the concept, or null when unowned. */
  readonly ownerPath: string | null;
  /** The exported names that implement the concept in the owner module. */
  readonly symbols: readonly string[];
  readonly status: ConceptStatus;
  /** The destination the fix pass will move the owner to (`needs-move`). */
  readonly targetPath?: string;
  /** Why the status is what it is, when the table alone would mislead. */
  readonly note?: string;
  /**
   * Type pairs the concept's owner keeps separate on purpose (N-3). The rule
   * stops reporting a declared pair, and reports the declaration as stale
   * when the pair stops existing or stops overlapping — so a declaration
   * licenses a measured distinction, never a name that has moved on.
   */
  readonly distinctFrom?: readonly DistinctTypePair[];
}

/**
 * One N-4 lexicon term: the folder basenames a tree licenses. A term either
 * names one of the glossary's cross-cutting concepts or is a capability noun
 * the tree ships. `names` is a list because two folder names can denote one
 * concept (`events` and `wait` for the wait family) and a compound capability
 * noun (`run-store`) is one name, never two words.
 */
interface FolderLexiconTerm {
  /** The roster `concept` this term names, or null for a capability noun. */
  readonly concept: string | null;
  readonly names: readonly string[];
  /** Why the term is licensed, when its name alone would mislead. */
  readonly note?: string;
}

/**
 * One per-folder declaration (N-4): "this folder name is deliberate". The same
 * expiring-allowlist discipline as V-10 — `finding` is an open OI/BH id, or
 * null when the name is simply deliberate, and `expires` is an ISO date inside
 * the lexicon's review horizon. A mechanism word is silenced only by a
 * declaration that carries a finding.
 */
export interface FolderNameDeclaration {
  /** Tree-root-relative folder path. */
  readonly path: string;
  /** The basename the declaration licenses; a rename invalidates it. */
  readonly name: string;
  readonly reason: string;
  readonly finding: string | null;
  /** ISO date after which the declaration no longer licenses the name. */
  readonly expires: string;
}

/**
 * The N-4 folder-name lexicon: the names this tree may use, the per-folder
 * declarations that extend them, and the mechanism words N-4 rejects on top of
 * S-5's ban list. `reviewedOn` is the policy review date that declaration
 * expiries and their 90-day ceiling are judged against, so the rule stays a
 * function of (graph, manifest, context) instead of the wall clock.
 */
export interface FolderLexicon {
  readonly reviewedOn: string;
  readonly terms: readonly FolderLexiconTerm[];
  readonly declarations: readonly FolderNameDeclaration[];
  /** Mechanism words N-4 rejects in addition to `bannedFolderNames` (S-5). */
  readonly extraMechanismNames: readonly string[];
}

/** One declared durable fact: its artifact path pattern, its single writer and readers. */
export interface FactDeclaration {
  /** Stable fact name, unique across the tree's declarations. */
  readonly name: string;
  /** Repo-relative artifact name or path pattern (`steps/<NNNN>/output.json`). */
  readonly artifact: string;
  /** Repo-relative module paths that write the artifact; exactly one owner. */
  readonly writers: readonly string[];
  /** Repo-relative module paths that read the artifact. */
  readonly readers: readonly string[];
  readonly note?: string;
}

/** The closed cross-cutting-rule vocabulary a charter must account for. */
export const RULE_HOMES = [
  "path-resolution",
  "config-write",
  "terminal-state",
  "attempt-accounting",
  "schema-version",
  "run-identity",
] as const;

/** One cross-cutting rule kind whose single owner module is declared. */
export type RuleHome = (typeof RULE_HOMES)[number];

/** One declared cross-cutting rule home. */
export interface RuleHomeEntry {
  readonly rule: RuleHome;
  /** Repo-relative module path that owns the rule's single implementation. */
  readonly home: string;
  readonly note?: string;
}

/**
 * What an adapter-resolved target is: leaf data (`asset`) or a parsed code
 * carrier (`component`). S1 ships assets; the component role is declared here
 * so S2 can add its parser without changing this vocabulary.
 */
type AdapterRole = "asset" | "component";

/** The component parser kinds this checker knows. A new syntax family is code. */
export type ComponentParserId = "script-block";

/**
 * A tree-declared non-TypeScript import rule. Matching is exact on
 * `(extension, query)`; the engine resolves the path and never falls back to
 * TypeScript after a match. `include` is tree-root-relative and defaults to
 * the whole tree. Declared per tree, never copied by `treeManifest()`, so a
 * rule cannot branch on it.
 */
export interface LanguageAdapter {
  /** Stable kebab-case id, unique per tree; a resolution error names it. */
  readonly id: string;
  /** Lowercase extension with the dot (`.md`); never a TS source extension. */
  readonly extension: string;
  /** Query including the leading `?` (`?raw`); absent means no query. */
  readonly query?: string;
  readonly role: AdapterRole;
  /** Required for `component`, forbidden for `asset`. */
  readonly parser?: ComponentParserId;
  /** Tree-root-relative globs; absent or non-empty means the whole tree. */
  readonly include?: readonly string[];
}

/**
 * The project's package layers, ordered low → high; the rule layer reads only
 * the order, never a count or a known id. TrailStep's ladder is data here.
 */
export const TREE_LAYERS = [
  "runtime",
  "surfaces",
  "transport",
  "products",
  "trailleap",
  "mountains",
  "legacy",
] as const;

/**
 * One folder-rank number. Deliberately NOT a closed union: a project's folder
 * ladder grows by declaring another rank. Validation (not the type) enforces a
 * non-negative integer, strictly ascending in the declared order. Tree layers
 * are a separate named scale and never share this type.
 */
export type RankLevel = number;

/**
 * The group-name vocabulary. It is a validated string rather than a closed
 * union so a new tree (a package outside `engine/core`) can declare its own
 * groups without a cast. `manifestProblems` is the validator: names must be
 * non-empty kebab-case, each group's root must end in its name, and every
 * `targetGroup` must be declared by that tree's `docGroups` or an unranked
 * group. The type deliberately stays open; the runtime stays closed.
 */
type CurrentGroupName = string;

/** The normative group names declared by amended §8.1; same validated vocabulary. */
type TargetGroupName = string;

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
interface ForbiddenPeerPair {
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
  /** N-3's duplicate-shape detector: minimum members and overlap score. */
  readonly conceptOverlap: {
    /** Intersection / larger member count; at or above this is a duplicate. */
    readonly threshold: number;
    /** Types with fewer members are never compared (too little shape to judge). */
    readonly minimumMembers: number;
  };
}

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

type CoverageDeferralSlice = (typeof COVERAGE_DEFERRAL_SLICES)[number];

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
  /** Repo-relative package root (`engine/core`, `mountains/arch`). */
  readonly root: string;
  /** Repo-relative tsconfig; defaults to `<root>/tsconfig.json`. */
  readonly tsconfig?: string;
  /** Tree-root-relative globs added to the analyzed file set beyond the tsconfig. */
  readonly include?: readonly string[];
  /** Tree-root-relative exclusions, each with a reason (A4). */
  readonly exclude?: readonly TreeExclude[];
  /** File extensions that make a file source for coverage; defaults to the TS set. */
  readonly sourceExtensions?: readonly string[];
  /**
   * Declared non-TypeScript import adapters. Data only: `treeManifest()` does
   * not copy it, so no rule sees it. Absent means TS-only resolution.
   */
  readonly adapters?: readonly LanguageAdapter[];
  readonly gate: TreeGate;
  readonly ranks: readonly RankLayer[];
  readonly unrankedGroups: readonly UnrankedGroup[];
  /** Owner folders that legitimately dispatch a loop (G1); see `rule-g1.ts`. */
  readonly dispatchers?: readonly string[];
  readonly typeOnlyFamilies: readonly string[];
  readonly contractFamilyRoots: readonly string[];
  /** The cross-cutting concepts this tree owns, per the N-3 roster. */
  readonly concepts?: readonly ConceptEntry[];
  /** Declared durable facts and their single writer/readers (N-5, charter P3-D). */
  readonly facts?: readonly FactDeclaration[];
  /** Declared single homes for the six cross-cutting rules (charter P3-D). */
  readonly ruleHomes?: readonly RuleHomeEntry[];
  /**
   * The tree's folder-name lexicon (N-4). Absent means the rule is inert for
   * this tree: the core pilot declares one, every other tree opts in only by
   * shipping a lexicon of its own.
   */
  readonly folderLexicon?: FolderLexicon;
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
