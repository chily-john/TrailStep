/**
 * Front door for the parallel delegate fan-out.
 *
 * `src/index.ts` publishes `delegateParallel` from here and never a sibling
 * file. That is the whole door: the parallel input/output shapes and
 * `normalizeDelegateParallelTasks` are consumed only by `workflow.ts` and its
 * colocated test, so they stay private rather than joining a "just in case"
 * barrel.
 */

export { delegateParallel } from "./workflow.js";
