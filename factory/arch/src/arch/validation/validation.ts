/**
 * Public surface of manifest validation.
 *
 * The shared-policy validator (`manifest-validation.ts`) and the tree-body
 * validator (`manifest-tree-validation.ts`) are one capability: both answer
 * "is this registry valid data?" and the shared validator calls the tree one.
 * Callers import this door so neither file is a reach-in target.
 */

export { folderLexiconProblems } from "./lexicon-validation.js";
export { registryProblems, treeBodyProblems } from "./manifest-tree-validation.js";
export {
  assertManifestValid,
  type ManifestProblem,
  manifestProblems,
} from "./manifest-validation.js";
