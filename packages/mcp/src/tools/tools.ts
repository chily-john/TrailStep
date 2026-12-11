/**
 * Front door for the MCP tool adapters.
 *
 * `src/index.ts` and `src/server.ts` import this module, never a sibling tool
 * file: the adapters are one capability (run, watch, answer, resume, list, and
 * per-workflow discovery), and this door is the only public surface of it.
 * Tests may still import a tool directly to target one adapter.
 */

export {
  loadPerWorkflowTools,
  type PerWorkflowToolDefinition,
  resolvePerWorkflowToolsEnabled,
} from "./per_workflow.js";
export {
  type RunWorkflowFailedResult,
  type RunWorkflowStartedResult,
  type RunWorkflowToolError,
  type RunWorkflowToolOptions,
  type RunWorkflowToolResult,
  runWorkflowTool,
} from "./run_workflow.js";
export { type TrstAnswerOptions, type TrstAnswerResult, trstAnswer } from "./trst_answer.js";
export {
  type TrstListOptions,
  type TrstListResult,
  type TrstListWorkflowEntry,
  trstList,
} from "./trst_list.js";
export { type TrstResumeOptions, type TrstResumeResult, trstResume } from "./trst_resume.js";
export {
  type TrstWatchCrash,
  type TrstWatchCrashCode,
  type TrstWatchFailure,
  type TrstWatchOptions,
  type TrstWatchParams,
  type TrstWatchProgress,
  type TrstWatchProgressEvent,
  type TrstWatchResult,
  type TrstWatchRunState,
  type TrstWatchVerbosity,
  type TrstWatchWait,
  type TrstWatchWaitFor,
  trst_watch,
} from "./trst_watch.js";
