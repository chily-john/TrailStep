import type { Event } from "../../../contracts/events/events.types.js";
import type {
  EvidenceDiagnostic,
  EvidenceExecutionState,
} from "../../../contracts/evidence/evidence.js";
import type { RunState } from "../../../contracts/run-state/run-state.types.js";
import { findLifecycleTerminalEvent, selectCurrentLifecycleCycle } from "../events/events.js";
import { isPidAlive, isRunLockLive, type RunLock, readRunLock } from "../run-lock/run-lock.js";
import { deriveRunStateFold } from "../run-state/run-state.js";

/**
 * The single shared run-state classifier.
 *
 * It is deliberately provider-neutral and side-effect free. MCP watch and CLI
 * observe format the result; they must not re-derive terminal/wait/orphan
 * semantics from their own event scans. The projection is based on parsed
 * events plus two cheap signals:
 *
 * - `run.lock`: a live process is actually driving the run.
 * - the folded run state from the trail (`branch.created` /
 *   `branch.statusChanged` events, plus pending `wait.started` events).
 *
 * State mapping is intentionally conservative:
 * - the current lifecycle cycle's terminal event wins; a run reopened by
 *   `workflow.resumed` or `workflow.retryStarted` is judged by events after
 *   that reopen, not by an earlier cycle's terminal/cancellation;
 * - `workflow.cancelRequested` is cancellation-in-progress, never terminal: no
 *   terminal event has ended the cycle yet. A live owner stays `active`; a
 *   dead owner parked on a wait would discard the request if the wait were
 *   answered, so it is `unknown` with a cancellation-pending diagnostic.
 *   Every other non-terminal outcome appends that diagnostic;
 * - a pending wait in the current cycle is `waiting`, even when the owner is
 *   gone (an operator answer is the next move, not an orphan) — unless a
 *   cancellation is pending, which must never be reported as an answerable
 *   wait;
 * - a live run lock is `active`, because the lock is direct evidence that a
 *   process is driving the run;
 * - without a live lock, any trail (including an empty one) with no terminal
 *   event and no pending wait is `stale` + `stale-owner` (nothing is driving
 *   it); an empty trail with a live lock remains `active`/`started`;
 * - an incomplete bounded scan with a current-cycle terminal event stays
 *   terminal; without a live lock it stays `unknown` with `budget-exceeded`
 *   (plus `cancellation-pending` when a cancellation is pending); with a live
 *   lock it is `active` (a live lock is direct evidence a process is driving
 *   the run), keeping `budget-exceeded` and any `cancellation-pending`.
 *
 * Root workflow identity comes from the root `workflow.started` event (from
 * the scan or a bounded head read seam), else the root branch identity, else
 * it is omitted; it is never borrowed from a terminal, last, or child event.
 */

/** Diagnostic appended to any non-terminal outcome while a cancellation is pending. */
const CANCELLATION_PENDING_DIAGNOSTIC: EvidenceDiagnostic = {
  code: "cancellation-pending",
  message: "A cancellation was requested but no terminal event has been recorded.",
};

/** Trap message: a dead run parked on a wait must not be presented as answerable. */
const CANCELLATION_PENDING_TRAP_MESSAGE =
  "Cancellation was requested, but no live owner or terminal event remains, and answering a wait or continuing would discard the request. Finish the cancellation (cancel) or deliberately discard it (continue).";

export interface ClassifyRunStateOptions {
  readonly runDir: string;
  readonly events: readonly Event[];
  /** `undefined` reads `run.lock`; `null` means the caller knows it is absent. */
  readonly lock?: RunLock | null;
  /** True when the bounded event scan reached the end of the trail. */
  readonly eventsComplete?: boolean;
  /**
   * Root `workflow.started` recovered outside the scanned window (bounded
   * head read). Ignored unless it is a `workflow.started` event.
   */
  readonly startedEvent?: Event;
  /** Test seam for pid liveness. */
  readonly pidIsAlive?: (pid: number) => boolean;
}

export interface RunStateClassification {
  readonly state: EvidenceExecutionState;
  readonly diagnostics: readonly EvidenceDiagnostic[];
  readonly terminalEvent?: Event;
  readonly pendingWaits: readonly Event[];
  readonly startedEvent?: Event;
  readonly lastEvent?: Event;
  readonly workflowId?: string;
  readonly startedEventId?: string;
  readonly eventCount: number;
  readonly ownerPid?: number;
  readonly ownerAlive: boolean;
  readonly trackStatus?: string;
}

/** Watch-oriented vocabulary derived from the same classification. */
export type WatchRunState =
  | "started"
  | "in-progress"
  | "waiting"
  | "terminal"
  | "crashed"
  | "unknown";

export async function classifyRunState(
  options: ClassifyRunStateOptions,
): Promise<RunStateClassification> {
  const pidIsAlive = options.pidIsAlive ?? isPidAlive;
  const lock =
    options.lock === undefined ? ((await readRunLock(options.runDir)) ?? null) : options.lock;
  const lockLive = lock !== null && isRunLockLive(lock, pidIsAlive);

  // A run that was reopened starts a new lifecycle cycle. Earlier terminal,
  // cancellation and wait events belong to the old cycle and must not decide
  // the current state; the shared helper is the one rule every consumer uses.
  const cycleEvents = selectCurrentLifecycleCycle(options.events);
  const terminal = findLifecycleTerminalEvent(cycleEvents);
  const cancelRequested = findLastEventOfType(cycleEvents, "workflow.cancelRequested");
  const startedEvent = resolveStartedEvent(options.events, options.startedEvent);
  const lastEvent = options.events.at(-1);
  // The trail is the only truth: the single event fold derives branch, wait
  // and lifecycle state for the current cycle across any reopen boundary.
  const folded = deriveRunStateFold(options.events);
  const pendingWaits = folded.currentPendingWaitEvents;
  const foldedState = folded.state;
  const ownerPid = lock?.pid;
  const ownerAlive = ownerPid === undefined ? false : pidIsAlive(ownerPid);
  const workflowId = deriveRootWorkflowId(foldedState, startedEvent);
  const trackStatus = foldedState.status;
  const waitingBranch = foldedState.branches.some((branch) => branch.status === "waiting");

  const base = {
    pendingWaits,
    eventCount: options.events.length,
    ownerPid,
    ownerAlive,
    ...(startedEvent === undefined ? {} : { startedEvent, startedEventId: startedEvent.id }),
    ...(lastEvent === undefined ? {} : { lastEvent }),
    ...(terminal === undefined ? {} : { terminalEvent: terminal.event }),
    ...(workflowId === undefined ? {} : { workflowId }),
    ...(trackStatus === undefined ? {} : { trackStatus }),
  } as const;

  if (terminal !== undefined) {
    return { ...base, state: terminal.state, diagnostics: [] };
  }

  if (options.eventsComplete === false) {
    const diagnostics = appendCancellationPending(
      [
        {
          code: "budget-exceeded",
          message: lockLive
            ? "The event trail scan was incomplete, but a live lock owner is driving the run."
            : "The event trail scan was incomplete, so the run state is unknown.",
        },
      ],
      cancelRequested,
    );
    // A live lock is direct evidence a process is driving the run even when
    // the bounded scan did not cover the whole trail; without one, fail closed.
    return { ...base, state: lockLive ? "active" : "unknown", diagnostics };
  }

  // A request is not terminal: only the runtime's terminal events end a cycle.
  // A live owner is still driving the run and will act on the request.
  if (cancelRequested !== undefined && lockLive) {
    return {
      ...base,
      state: "active",
      diagnostics: [CANCELLATION_PENDING_DIAGNOSTIC],
    };
  }

  // Without a live owner, a parked wait is a trap: answering it (or continuing)
  // clears the cancellation marker and resumes the run, silently discarding the
  // request. Report an unanswerable crash instead of `waiting`.
  if (cancelRequested !== undefined && !lockLive && (pendingWaits.length > 0 || waitingBranch)) {
    return {
      ...base,
      state: "unknown",
      diagnostics: [
        {
          code: "cancellation-pending",
          message: CANCELLATION_PENDING_TRAP_MESSAGE,
        },
      ],
    };
  }

  if (pendingWaits.length > 0 || waitingBranch) {
    // A waiting branch with a dead owner is intentionally neither stale nor
    // flagged: the durable wait is the run's resting state.
    return { ...base, state: "waiting", diagnostics: [] };
  }

  // A live run lock is direct evidence that a process is driving the run.
  // Waiting is already handled above from a durable event.
  if (lockLive) {
    return { ...base, state: "active", diagnostics: [] };
  }

  // No live lock, no terminal event and no pending wait: nothing is driving
  // the run. This holds for an empty trail too: a freshly published run has a
  // live lock, so an ownerless trail (empty or not) can never become an
  // indefinite `started` watch.
  return {
    ...base,
    state: "stale",
    diagnostics: appendCancellationPending(
      [
        {
          code: "stale-owner",
          message: "No live process holds the run lock and no terminal event was recorded.",
        },
      ],
      cancelRequested,
    ),
  };
}

/**
 * Root workflow identity: the root `workflow.started` event when present, else
 * the root branch's own identity, else omitted. Child branch and terminal/last
 * events never supply the root id.
 */
export function deriveRootWorkflowId(
  state: RunState,
  startedEvent: Event | undefined,
): string | undefined {
  if (startedEvent !== undefined && startedEvent.type === "workflow.started") {
    return startedEvent.workflowId;
  }
  const rootBranch = state.branches.find(
    (branch) => branch.branchId === state.rootBranchId && branch.parentBranchId === undefined,
  );
  return rootBranch?.workflowId;
}

function resolveStartedEvent(
  events: readonly Event[],
  supplied: Event | undefined,
): Event | undefined {
  if (supplied?.type === "workflow.started") {
    return supplied;
  }
  return events.find((event) => event.type === "workflow.started");
}

/** Map the canonical classification to the core watch vocabulary. */
export function toWatchRunState(classification: RunStateClassification): WatchRunState {
  switch (classification.state) {
    case "active":
      return classification.eventCount === 0 ? "started" : "in-progress";
    case "waiting":
      return "waiting";
    case "completed":
    case "failed":
    case "cancelled":
      return "terminal";
    case "stale":
      return "crashed";
    case "unknown":
      return "unknown";
  }
}

/** The five public watch states; canonical `unknown` is surfaced as `crashed`. */
export type PublicWatchRunState = Exclude<WatchRunState, "unknown">;

/**
 * Map the canonical classification to the public five-state watch vocabulary.
 *
 * `unknown` becomes `crashed` because the watch will not observe further
 * progress in either case; the MCP crash payload keeps the forensic difference
 * between canonical `unknown` and `stale` in `crash.code`.
 */
export function toPublicWatchRunState(classification: RunStateClassification): PublicWatchRunState {
  const projected = toWatchRunState(classification);
  return projected === "unknown" ? "crashed" : projected;
}

/**
 * Last event of a type within the supplied window. Callers pass the current
 * cycle when the event must not be selected from a superseded cycle.
 */
function findLastEventOfType(events: readonly Event[], type: Event["type"]): Event | undefined {
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index];
    if (event?.type === type) {
      return event;
    }
  }
  return undefined;
}

/**
 * Keep the state-specific diagnostic first and append the pending-cancellation
 * reason, so presentation surfaces can join every message without losing the
 * state reason.
 */
function appendCancellationPending(
  diagnostics: readonly EvidenceDiagnostic[],
  cancelRequested: Event | undefined,
): readonly EvidenceDiagnostic[] {
  return cancelRequested === undefined
    ? diagnostics
    : [...diagnostics, CANCELLATION_PENDING_DIAGNOSTIC];
}
