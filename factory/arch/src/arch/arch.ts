/**
 * Public surface of the architecture policy layer.
 *
 * This door exposes the files directly in `arch/`: the registry (the shared
 * rule table and the per-tree bodies) and the tree/glob helpers. The
 * subfolders keep their own doors (`coverage/coverage.ts`,
 * `validation/validation.ts`, `artifacts/artifacts.ts`, `engine/engine.ts`,
 * `rules/rules.ts`); importing one of those directly is the sanctioned
 * front-door path, and keeping them out of this facade means a policy file
 * never has to import a capability that imports it back.
 */

export type {
  ArchConventions,
  ArchManifest,
  ArchRegistry,
  CurrentGroupName,
  DemotionRecord,
  Exemption,
  ForbiddenPeerPair,
  RankGroup,
  RankLayer,
  RankLevel,
  REPO_LEVEL_RULE_IDS,
  RepoLevelRuleId,
  RuleId,
  RuleSeverity,
  RuleSpec,
  TargetGroupName,
  UnrankedGroup,
} from "./manifest.js";
export { manifest, treeManifest } from "./manifest.js";
export {
  type AdapterRole,
  type ArchTree,
  CORE_TREE,
  CORE_TREE_ID,
  COVERAGE_DEFERRAL_SLICES,
  type ComponentParserId,
  type ConceptEntry,
  type ConceptStatus,
  type CoverageDeferralSlice,
  type CoverageExemption,
  coverageExemptionProblem,
  DEFAULT_SOURCE_EXTENSIONS,
  FACTORY_ARCH_TREE,
  globToRegExp,
  type LanguageAdapter,
  matchesAnyGlob,
  type SourceOutOfScope,
  sourceOutOfScopeProblem,
  TREE_LAYERS,
  TREES,
  type TreeExclude,
  type TreeGate,
  type TreePolicyProblem,
  treeAdapterProblems,
  treeAdapters,
  treeComponentExtensions,
  treeExcludeGlobs,
  treeExcludeProblem,
  treeIncludeGlobs,
  treeLayerProblems,
  treeSourceExtensions,
  treeTsconfigPath,
} from "./trees/trees.js";
