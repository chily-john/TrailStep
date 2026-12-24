/**
 * Generic architecture manifest and tree-policy vocabulary.
 *
 * This package owns the manifest schema as data: no repository paths, package
 * names, rule implementations or project-specific values live here. A
 * consumer supplies the manifest through `.mountain/arch.manifest.json` and
 * registers rule implementations through the checker's open rule registry.
 */

/** How a rule is enforced. `review` rules have no checker implementation. */
export type RuleSeverity = "strict" | "report" | "review";

/**
 * A rule identifier. The checker's rule registry owns the known set, so a
 * consumer may add or override rules and validate their IDs against it.
 */
export type RuleId = string;

/** The declared scope of a rule or demotion, evaluated centrally by the checker. */
export interface RuleScope {
  /** Project-root-relative globs; present means only matching paths are in scope. */
  readonly include?: readonly string[];
  /** Project-root-relative globs always excluded from this rule or demotion. */
  readonly exclude?: readonly string[];
  /** Group names whose files are in scope (evaluated against the tree graph). */
  readonly groups?: readonly string[];
  /** Rank numbers whose files are in scope (evaluated against the tree graph). */
  readonly ranks?: readonly number[];
}

/**
 * The closed T-3 check vocabulary. A `testQuality` declaration names one
 * check, so an exemption cannot silence a different finding on the same file.
 */
export type TestQualityCheck =
  | "test-no-assertion"
  | "test-tautology"
  | "test-no-production-call"
  | "test-empty-body";

/** One declared T-3 exemption with an OI/BH finding id and an expiry date. */
export interface TestQualityDeclaration {
  readonly path: string;
  readonly check: TestQualityCheck;
  readonly reason: string;
  readonly finding: string;
  readonly expires: string;
}

/** The T-3 expiring allowlist. */
export interface TestQualityPolicy {
  readonly reviewedOn: string;
  readonly declarations: readonly TestQualityDeclaration[];
}

/** One rule's severity, doc anchor, optional scope, and one-line fix recipe. */
export interface RuleSpec {
  readonly severity: RuleSeverity;
  readonly anchor: string;
  readonly fix: string;
  /** Optional external tool/owner that enforces the rule (for example `"biome"`). */
  readonly owner?: string;
  readonly notes?: string;
  readonly scope?: RuleScope;
}

/**
 * The file-size budget shared by `G6` and the external tool that owns the
 * line cap. `owner` and `rule` name that external tool and its rule id; the
 * generic defaults describe Biome, and a consumer may declare another tool
 * instead. The checker only reports the cap; it never reimplements the tool.
 */
export interface FileLinesBudget {
  readonly limit: number;
  readonly owner: string;
  readonly rule: string;
}

/** One documented semantic exemption, matched by rule plus path. */
export interface Exemption {
  readonly rule: RuleId;
  readonly path: string;
  readonly reason: string;
}

/**
 * A strict → report demotion recorded by `demotionProtocol`. Scope makes the
 * lowering folder- or path-specific; expiry makes every open record a dated,
 * greppable fact instead of a silent per-folder switch.
 */
export interface DemotionRecord {
  readonly rule: RuleId;
  readonly scope: RuleScope;
  readonly from: "strict";
  readonly to: "report";
  readonly noiseCount: number;
  readonly reason: string;
  readonly reviewedCommit: string;
  /** `YYYY-MM-DD`; validation rejects a record expired against the review date. */
  readonly expiresAt: string;
}

/** One placement counter the scorecard summary deliberately does not compute. */
export interface OmittedPlacementCounter {
  readonly counter: string;
  readonly reason: string;
}

export interface DemotionProtocol {
  readonly minimumNoiseCount: number;
  readonly requiresReviewedCommit: true;
  readonly requiresScorecardTelemetry: true;
  /** The policy review date demotion expiries are judged against. */
  readonly reviewedOn?: string;
}

export interface ArchManifest {
  /** Manifest schema version; only 1 is supported and unsupported versions fail closed. */
  readonly schemaVersion: 1;
  readonly ranks: readonly import("./manifest-types.js").RankLayer[];
  readonly unrankedGroups: readonly import("./manifest-types.js").UnrankedGroup[];
  readonly dispatchers: readonly string[];
  readonly typeOnlyFamilies: readonly string[];
  readonly contractFamilyRoots: readonly string[];
  readonly docUri: string;
  readonly conventions: import("./manifest-types.js").ArchConventions;
  readonly rules: Readonly<Record<RuleId, RuleSpec>>;
  readonly ruleOrder: readonly RuleId[];
  readonly concepts: readonly import("./manifest-types.js").ConceptEntry[];
  readonly facts: readonly import("./manifest-types.js").FactDeclaration[];
  readonly ruleHomes: readonly import("./manifest-types.js").RuleHomeEntry[];
  readonly folderLexicon?: import("./manifest-types.js").FolderLexicon;
  readonly budgets: {
    readonly folderWidth: {
      readonly owner: { readonly gate: number };
      readonly bandRoot: { readonly gate: number };
    };
    readonly fileLines: FileLinesBudget;
  };
  readonly exemptions: readonly Exemption[];
  readonly testQuality: TestQualityPolicy;
  readonly demotionProtocol: DemotionProtocol;
  readonly demotions: readonly DemotionRecord[];
}

/**
 * The optional declarative package/workspace model. A project with no package
 * layer omits it entirely; package-level rules (the built-in package boundary
 * rule and consumer repo rules) then skip cleanly. When declared, `packages`
 * lists project-root-relative package roots; each root is a declared tree (so
 * its layer and analyzed sources come from that tree) and contains a
 * `package.json` manifest. No filesystem workspace discovery feeds generic
 * tree analysis.
 */
export interface PackageModel {
  /** Project-root-relative package roots, unique and '/'-separated. */
  readonly packages: readonly string[];
}

export interface ArchRegistry extends ArchManifest {
  readonly treeLayers: readonly string[];
  readonly trees: readonly import("./manifest-types.js").ArchTree[];
  readonly coverageExemptions: readonly import("./manifest-types.js").CoverageExemption[];
  readonly sourceOutOfScope: readonly import("./manifest-types.js").SourceOutOfScope[];
  /**
   * Optional declarative package/workspace model for package-level rules
   * (G9 and consumer repo rules). Absent means a tree-only project whose
   * package rules skip; generic tree analysis never discovers packages from
   * pnpm-workspace files or package.json.
   */
  readonly packageModel?: PackageModel;
  /** Optional consumer-defined deferral slice vocabulary for coverage exemptions. */
  readonly coverageDeferralSlices?: readonly string[];
  /**
   * Optional project-wide vocabulary for declared rule homes. When present, every
   * `ruleHomes[].rule` must name one of these entries; when absent, rule names
   * are validated as open kebab-case strings.
   */
  readonly ruleHomeVocabulary?: readonly string[];
  /**
   * Optional project-root-relative module paths exporting a `rules` array of
   * consumer `RuleModule`s. The CLI launcher loads them over the built-ins and
   * fails closed when a module is missing or malformed.
   */
  readonly ruleModules?: readonly string[];
  /** Optional SARIF tool driver name; defaults to `arch-check`. */
  readonly toolName?: string;
  /** Optional scorecard artifact path; defaults to `.mountain/arch/architecture-scorecard.json`. */
  readonly scorecardPath?: string;
  readonly placementCounters: {
    readonly exportsDenominator: string;
    readonly omitted: readonly OmittedPlacementCounter[];
  };
}

/**
 * Merges the shared policy with one tree's body into the single object the
 * engine and the rules receive. It deliberately carries no `trees`, `gate` or
 * coverage lists, so a rule cannot branch on the registry.
 */
export function treeManifest(
  manifest: ArchManifest,
  tree: import("./manifest-types.js").ArchTree,
): ArchManifest {
  return {
    schemaVersion: manifest.schemaVersion,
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
