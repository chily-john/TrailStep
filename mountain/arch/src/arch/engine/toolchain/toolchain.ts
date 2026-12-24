/** Public surface of the toolchain seam. */

export { compareStrings, isInside, relativePosixPath } from "@mountain/policy";
export {
  adapterSelectsFile,
  collectSourceFiles,
  loadTsconfig,
  selectPathOnlyFiles,
  type TreeFileAdapter,
  type TreeFileSelectionOptions,
  treeRelativePath,
  walkTreeFiles,
} from "./tsconfig.js";
