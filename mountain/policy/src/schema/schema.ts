/** Public surface of the generic manifest schema layer. */

export {
  DEFAULT_BUDGETS,
  DEFAULT_DEMOTION_PROTOCOL,
  DEFAULT_DOC_URI,
  DEFAULT_PLACEMENT_COUNTERS,
  DEFAULT_POLICY_REVIEWED_ON,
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
  FileLinesBudget,
  OmittedPlacementCounter,
  PackageModel,
  RuleId,
  RuleScope,
  RuleSeverity,
  RuleSpec,
  TestQualityCheck,
  TestQualityDeclaration,
  TestQualityPolicy,
} from "./manifest.js";
export { treeManifest } from "./manifest.js";
export {
  ManifestError,
  type ManifestErrorDetails,
} from "./manifest-error.js";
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
export {
  type ComponentParserId,
  DEFAULT_SOURCE_EXTENSIONS,
  DEFAULT_UNCLASSIFIED_SOURCE_EXTENSIONS,
} from "./manifest-types.js";
export {
  MANIFEST_SCHEMA_VERSION,
  type ManifestSchemaVersionProblem,
  manifestSchemaVersionProblem,
  normalizeArchRegistry,
  SUPPORTED_MANIFEST_SCHEMA_VERSIONS,
} from "./profile.js";
export {
  compareStrings,
  coverageExemptionProblem,
  DEFAULT_COMPONENT_PARSERS,
  isInside,
  matchesAnyGlob,
  packageModelRoots,
  relativePosixPath,
  sourceOutOfScopeProblem,
  treeAdapterProblems,
  treeAdapters,
  treeAllowsMissingTsconfig,
  treeComponentExtensions,
  treeExcludeGlobs,
  treeExcludeProblem,
  treeHasPathOnlyAdapter,
  treeIncludeGlobs,
  treeLayerProblems,
  treePathOnlyAdapters,
  treePathOnlyExtensions,
  treeSourceExtensions,
  treeTsconfigPath,
} from "./tree-policy.js";
