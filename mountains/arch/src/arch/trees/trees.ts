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

export { CORE_TREE, FACTORY_ARCH_TREE, TEST_QUALITY_POLICY } from "./core-trees.js";
export { CREATE_FLOWS_TREE } from "./create-flows-tree.js";
export {
  coverageExemptionProblem,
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
  type ArchConventions,
  type ArchTree,
  type ConceptEntry,
  type CoverageExemption,
  type FactDeclaration,
  type FolderLexicon,
  type FolderNameDeclaration,
  type LanguageAdapter,
  type RankGroup,
  type RankLayer,
  type RankLevel,
  RULE_HOMES,
  type RuleHome,
  type RuleHomeEntry,
  type SourceOutOfScope,
  TREE_LAYERS,
  type TreeExclude,
  type TreeGate,
  type UnrankedGroup,
} from "./tree-types.js";
