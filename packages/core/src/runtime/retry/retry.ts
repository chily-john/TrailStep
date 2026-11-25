// Front door for the retry replay family: failure classification, recorded
// attempt history, retry replay, and unresolved-failure lookup. Step retry and
// timeout policy shapes live in `authoring/policies`; the provider-facing spawn
// retry policy lives in `agent-targeting`.
export type { LatestUnresolvedFailure } from "../../internal/run-store/summaries/summaries.js";
export { selectLatestUnresolvedFailure } from "../../internal/run-store/summaries/summaries.js";
export { replayToRetryFailure } from "./replay-to-retry-failure.js";
