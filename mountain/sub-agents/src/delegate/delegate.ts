/**
 * Front door for the delegate workflow capability.
 *
 * The folder is one capability: `schema.ts` owns the published input/output
 * types and the shapes the workflows declare, `workflow.ts` composes the ten
 * delegate workflows over `steps.ts` and `prompts.ts`. `src/index.ts` and
 * `src/delegate-parallel` import this module and never a sibling file.
 *
 * The list below is explicit on purpose: it is the folder's declared API, not a
 * convenience barrel, so a module that stops exporting a name breaks here
 * rather than silently disappearing from the capability surface. `steps.ts` and
 * `prompts.ts` are private implementation, and `LEAN_DELEGATE_EXECUTION` /
 * `defineDelegateWorkflow` are composition details with no outside consumer.
 */

export type {
  DelegateInput,
  DelegateMode,
  DelegateOutput,
  DelegateWorktreeInput,
} from "./schema.js";
export { architectureInputDescription, delegateWorktreeInputShape } from "./schema.js";
export {
  delegate,
  delegateArchitectPlanner,
  delegateExplore,
  delegateImplement,
  delegateQuickImplementor,
  delegateRelentlessDebugger,
  delegateReview,
  delegateSchemaFormatter,
  delegateSimpleExplore,
  delegateSmartImplementor,
} from "./workflow.js";
