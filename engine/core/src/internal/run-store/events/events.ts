// Front door for the run events family: event construction, lifecycle-cycle
// selection, plain payload reads, wait identity/scanning, and bounded head/tail
// event trail reads.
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
export type { EventHeadRead, EventHeadReadOptions } from "./head.js";
export { readFirstEventBounded } from "./head.js";
export type {
  LifecycleReopenEventType,
  LifecycleTerminal,
  LifecycleTerminalState,
} from "./lifecycle-cycle.js";
export {
  findLifecycleCycleStartIndex,
  findLifecycleTerminalEvent,
  isBlockedWorkflowOutput,
  isLifecycleReopenEvent,
  selectCurrentLifecycleCycle,
} from "./lifecycle-cycle.js";
export { readPlainPayload } from "./read-plain-payload.js";
export type { EventTailRead, EventTailReadOptions } from "./tail.js";
export { readEventTailBounded } from "./tail.js";
export type {
  WaitAnswerTargetResolution,
  WaitCancellationAmbiguity,
} from "./wait-events.js";
export {
  createWaitEvent,
  findLatestPendingWait,
  findPendingWaitsById,
  listCurrentPendingWaits,
  listPendingWaits,
  listWaitCancellationAmbiguities,
  readEventBranchId,
  readWaitAnswerFile,
  readWaitQuestion,
  resolveWaitAnswerTarget,
  waitEventBranchId,
  waitEventKey,
} from "./wait-events.js";
