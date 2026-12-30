// Front door for the run-state capability: the folded run-state contract types
// (an in-memory derivation of the event trail, never a persisted snapshot), the
// pure event-trail reducer, the lock-gated single writer, branch identity, and
// attempt accounting.
export type {
  BranchStatus,
  RunState,
  RunStateBranch,
  RunStatus,
  TrackTerminalKind,
} from "../../../contracts/run-state/run-state.types.js";
export { attemptBudget } from "./attempts.js";
export {
  allocateBranchId,
  branchKeyOf,
  matchPlannedBranch,
  requestedBranchIdForNode,
} from "./branch-identity.js";
export {
  branchSettlementForJoin,
  branchSettlementForSummary,
} from "./branch-state.js";
export type { RunStateFold, RunStateFoldState } from "./reducer.js";
export {
  deriveRunState,
  deriveRunStateFold,
  emptyRunState,
  foldRunStateEvents,
  openRunStateFold,
  projectRunState,
  reduceRunState,
} from "./reducer.js";
export { isWaitAnswered } from "./wait-answer.js";
export type { WaitCancellationAmbiguity } from "./wait-state.js";
export {
  readEventBranchId,
  waitEventBranchId,
  waitEventKey,
} from "./wait-state.js";
export type { OpenRunStateOptions, RunStateWriter } from "./writer.js";
export { openRunState } from "./writer.js";
