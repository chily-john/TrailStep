/**
 * The multi-tree registry's front door.
 *
 * The registry is one folder because the assembled file outgrew the 600-line
 * budget while `arch/` sat at its 8-child width gate: the owner folder gains a
 * level instead of a sibling. This door re-exports every name `arch/trees.ts`
 * exported, so importers change the specifier depth only — never a binding
 * name. It also exports the rank/convention vocabulary: that vocabulary lives
 * with the tree bodies so a tree module never imports `manifest.ts` back (which
 * would close an owner-folder cycle), and G8 requires the parent to read it
 * through this door.
 *
 * Ownership: `tree-types.ts` the vocabulary and layer ladder, `core-trees.ts`
 * the core/checker bodies and the shared conventions, `cli-tree.ts` and
 * `create-flows-tree.ts` their measured rank ladders, `report-trees.ts` the
 * generated package trees, `registry.ts` the assembled list and the policy
 * validators.
 */

export { CLI_TREE } from "./cli-tree.js";
export { CONCEPT_ROSTER, FACTORY_ARCH_CONCEPT_ROSTER, FOLDER_LEXICON } from "./concept-roster.js";
export { CORE_TREE, FACTORY_ARCH_TREE } from "./core-trees.js";
export { CREATE_FLOWS_TREE } from "./create-flows-tree.js";
export {
  coverageExemptionProblem,
  globToRegExp,
  matchesAnyGlob,
  sourceOutOfScopeProblem,
  TREES,
  treeAdapterProblems,
  treeAdapters,
  treeComponentExtensions,
  treeExcludeGlobs,
  treeExcludeProblem,
  treeIncludeGlobs,
  treeLayerProblems,
  treeSourceExtensions,
  treeTsconfigPath,
} from "./registry.js";
export {
  type AdapterRole,
  type ArchConventions,
  type ArchTree,
  COVERAGE_DEFERRAL_SLICES,
  type ComponentParserId,
  type ConceptEntry,
  type ConceptStatus,
  type CoverageDeferralSlice,
  type CoverageExemption,
  type CurrentGroupName,
  DEFAULT_SOURCE_EXTENSIONS,
  type DistinctTypePair,
  type FolderLexicon,
  type FolderLexiconTerm,
  type FolderNameDeclaration,
  type ForbiddenPeerPair,
  type LanguageAdapter,
  type RankGroup,
  type RankLayer,
  type RankLevel,
  type SourceOutOfScope,
  type TargetGroupName,
  TREE_LAYERS,
  type TreeExclude,
  type TreeGate,
  type TreePolicyProblem,
  type UnrankedGroup,
} from "./tree-types.js";
