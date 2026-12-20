// Front door for the run summaries family: run/track summaries, the shared
// run-state classifier, and the unresolved-failure selector used by summaries
// and retry replay.
export type {
  ClassifyRunStateOptions,
  PublicWatchRunState,
  RunStateClassification,
  WatchRunState,
} from "./classify-run-state.js";
export {
  classifyRunState,
  toPublicWatchRunState,
  toWatchRunState,
} from "./classify-run-state.js";
export type { LatestUnresolvedFailure } from "./latest-unresolved-failure.js";
export { selectLatestUnresolvedFailure } from "./latest-unresolved-failure.js";
export type { RunSummary, RunSummaryStatus } from "./run-summaries.js";
export {
  listRunSummaries,
  newestFirst,
  selectRecentFailedRunSummaries,
} from "./run-summaries.js";
export type {
  ReadWatchRunEventsSinceOptions,
  ResolveWatchStopOptions,
  WatchCrash,
  WatchCrashCode,
  WatchStopDecision,
  WatchStopWaitFor,
} from "./watch-observation.js";
export {
  describeWatchCrash,
  extractWatchTerminalFailure,
  readWatchRunEventsSince,
  readWatchRunTrail,
  resolveWatchStop,
} from "./watch-observation.js";
