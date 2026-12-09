/**
 * Public surface of the repository-shape checks.
 *
 * The checks in this folder assert the workspace contract: canonical package
 * tsconfigs, export surfaces, preinstall scripts, lint entry points, and Turbo
 * cache inputs. `root.ts` implements the repo-root lookup every check uses; this
 * door is what non-test callers import, including the golden engine test and the
 * inventory script's sibling test.
 */

export { findRepoRoot } from "./root.js";
