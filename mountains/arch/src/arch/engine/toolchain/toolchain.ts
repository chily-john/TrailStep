/**
 * Public surface of the toolchain seam.
 *
 * Two capabilities share this folder because they are the engine's only
 * filesystem/toolchain coupling: reading a project's tsconfig and selecting the
 * analyzed file set (`tsconfig.ts`), and the deterministic, `/`-separated path
 * helpers every other engine part compares with (`path-utils.ts`). Importing
 * this door keeps both behind one boundary.
 */

export { compareStrings, isInside, matchesAnyGlob, relativePosixPath } from "./path-utils.js";
export { collectSourceFiles, loadTsconfig } from "./tsconfig.js";
