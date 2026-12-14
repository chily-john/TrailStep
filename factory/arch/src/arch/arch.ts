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

export type { ArchManifest, ArchRegistry, RuleId } from "./manifest.js";
export { manifest, treeManifest } from "./manifest.js";
export {
  type ArchTree,
  CORE_TREE,
  type CoverageExemption,
  coverageExemptionProblem,
  matchesAnyGlob,
  sourceOutOfScopeProblem,
  TREES,
  treeAdapters,
  treeComponentExtensions,
  treeExcludeGlobs,
  treeIncludeGlobs,
  treeSourceExtensions,
  treeTsconfigPath,
} from "./trees/trees.js";
