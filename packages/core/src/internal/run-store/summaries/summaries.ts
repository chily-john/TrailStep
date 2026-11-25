// Front door for the run summaries family: run/track summaries, the shared
// run-state classifier, and the unresolved-failure selector used by summaries
// and retry replay.
export type {
  ClassifyRunStateOptions,
  PublicWatchRunState,
  RunStateClassification,
  TrackStateSignal,
  WatchRunState,
} from "./classify-run-state.js";
export {
  classifyRunState,
  readTrackStateSignal,
  toPublicWatchRunState,
  toWatchRunState,
} from "./classify-run-state.js";
export type {
  LatestUnresolvedFailure,
  SelectLatestUnresolvedFailureOptions,
} from "./latest-unresolved-failure.js";
export { selectLatestUnresolvedFailure } from "./latest-unresolved-failure.js";
export type { RunSummary, RunSummaryStatus } from "./run-summaries.js";
export {
  listRunSummaries,
  newestFirst,
  selectRecentFailedRunSummaries,
} from "./run-summaries.js";
export type { BranchSummary, TrackSummary } from "./track-summary.js";
