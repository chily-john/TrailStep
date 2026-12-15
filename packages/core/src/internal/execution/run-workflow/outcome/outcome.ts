// Front door for the run outcome decisions: cancel, complete, or fail.
export type { RequestCancellationOutcome } from "./cancellation.js";
export { cancelRun, requestCancellation } from "./cancellation.js";
export { completeRun } from "./completion.js";
export { failRun } from "./failure.js";
export type { RunOutcomeContext } from "./outcome.types.js";
