// Front door for the run events family: event construction, lifecycle-cycle
// selection, plain payload reads, wait identity/scanning, and bounded event
// trail reads.
export type {
  BoundedTextFileRead,
  RunEventsScanOptions,
  RunEventsScanResult,
} from "./bounded-readers.js";
export {
  readBoundedTextFile,
  readRunEventsBounded,
  scanRunEventsBounded,
} from "./bounded-readers.js";
export { createEvent } from "./create-run-event.js";
export type {
  LifecycleReopenEventType,
  LifecycleTerminal,
  LifecycleTerminalState,
} from "./lifecycle-cycle.js";
export {
  findLifecycleCycleStartIndex,
  findLifecycleTerminalEvent,
  isLifecycleReopenEvent,
  selectCurrentLifecycleCycle,
} from "./lifecycle-cycle.js";
export { readPlainPayload } from "./read-plain-payload.js";
export type { WaitCancellationAmbiguity } from "./wait-events.js";
export {
  findLatestPendingWait,
  findPendingWaitsById,
  listPendingWaits,
  listWaitCancellationAmbiguities,
  readEventBranchId,
  readWaitAnswerFile,
  readWaitQuestion,
  waitEventBranchId,
  waitEventKey,
} from "./wait-events.js";
