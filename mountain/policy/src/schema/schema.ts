/** Public surface of the generic manifest schema layer. */

export {
  DEFAULT_BUDGETS,
  DEFAULT_DEMOTION_PROTOCOL,
  DEFAULT_RULE_PACK,
  DEFAULT_TREE_CONVENTIONS,
  SEVERITY_PRESETS,
} from "./defaults.js";
export {
  ARCH_MANIFEST_FILE,
  type ArchProjectLocation,
  archManifestPath,
  type LoadArchRegistryOptions,
  loadArchRegistry,
  MOUNTAIN_CONFIG_DIRECTORY,
  type ResolveArchProjectOptions,
  resolveArchProjectLocation,
} from "./loader.js";
export type {
  ArchManifest,
  ArchRegistry,
  DemotionProtocol,
  DemotionRecord,
  Exemption,
  OmittedPlacementCounter,
  RuleId,
  RuleScope,
  RuleSeverity,
  RuleSpec,
  TestQualityCheck,
  TestQualityDeclaration,
  TestQualityPolicy,
} from "./manifest.js";
export { treeManifest } from "./manifest.js";
export type {
  ArchConventions,
  ArchTree,
  ConceptEntry,
  CoverageExemption,
  FactDeclaration,
  FolderLexicon,
  FolderNameDeclaration,
  LanguageAdapter,
  RankGroup,
  RankLayer,
  RankLevel,
  RuleHome,
  RuleHomeEntry,
  SourceOutOfScope,
  TreeExclude,
  TreeGate,
  TreePolicyProblem,
  UnrankedGroup,
} from "./manifest-types.js";
export { DEFAULT_SOURCE_EXTENSIONS } from "./manifest-types.js";
export { compareStrings, isInside, matchesAnyGlob, relativePosixPath } from "./path-utils.js";
export {
  coverageExemptionProblem,
  sourceOutOfScopeProblem,
  treeAdapterProblems,
  treeAdapters,
  treeComponentExtensions,
  treeExcludeGlobs,
  treeExcludeProblem,
  treeIncludeGlobs,
  treeLayerProblems,
  treeSourceExtensions,
  treeTsconfigPath,
} from "./tree-policy.js";
