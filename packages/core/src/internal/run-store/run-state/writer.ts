import type { Event } from "../../../contracts/events/events.types.js";
import { TrailStepFailureError } from "../../../contracts/failures/failures.js";
import type { RunState } from "../../../contracts/run-state/run-state.types.js";
import { appendEvent } from "../artifacts/artifacts.js";
import { readRunLock } from "../run-lock/run-lock.js";
import {
  emptyRunState,
  foldRunStateEvents,
  openRunStateFold,
  projectRunState,
  type RunStateFoldState,
  reduceRunState,
} from "./reducer.js";

export interface RunStateWriter {
  readonly runDir: string;
  /** Append to the trail and fold it into the in-memory state (the trail is the only durable record). */
  apply(event: Event): Promise<void>;
  /** Rebuild the in-memory fold from an event trail without writing. */
  fold(events: readonly Event[]): void;
  /** Await the queued appends; there is no separate materialized fold artifact. Idempotent. */
  settle(): Promise<void>;
  snapshot(): RunState;
}

export interface OpenRunStateOptions {
  readonly runDir: string;
  readonly runId: string;
  readonly workflowId: string;
  readonly owner: { readonly pid: number; readonly lockNonce: string };
  readonly flush?: "immediate" | "coalesced";
}

function headerState(options: OpenRunStateOptions): RunState {
  return emptyRunState({
    runId: options.runId,
    workflowId: options.workflowId,
    ownerPid: options.owner.pid,
    lockNonce: options.owner.lockNonce,
  });
}

/**
 * The only constructor of a run-state writer. Opening requires an acquired
 * run lock matching the supplied owner: a process that did not acquire the
 * lock cannot obtain a writer, which is what makes a non-owner append
 * structurally impossible rather than merely discouraged.
 */
export async function openRunState(options: OpenRunStateOptions): Promise<RunStateWriter> {
  const lock = await readRunLock(options.runDir);
  if (
    lock === undefined ||
    lock.pid !== options.owner.pid ||
    lock.nonce !== options.owner.lockNonce
  ) {
    throw new TrailStepFailureError({
      code: "run_state_writer_requires_lock",
      message: `Cannot open a run-state writer for ${options.runDir}: the run lock is not held by this owner.`,
      details: {
        runDir: options.runDir,
        expectedPid: options.owner.pid,
        ...(lock === undefined ? {} : { holderPid: lock.pid }),
      },
    });
  }

  const header = headerState(options);
  let state: RunStateFoldState = openRunStateFold(header);
  let pending: Promise<void> = Promise.resolve();
  const runDir = options.runDir;

  const assertLockStillHeld = async (): Promise<void> => {
    const current = await readRunLock(runDir);
    if (
      current === undefined ||
      current.pid !== options.owner.pid ||
      current.nonce !== options.owner.lockNonce
    ) {
      throw new TrailStepFailureError({
        code: "run_state_writer_stale",
        message: `Cannot append to ${runDir}: the run lock is no longer held by this writer.`,
        details: {
          runDir,
          expectedPid: options.owner.pid,
          ...(current === undefined ? {} : { holderPid: current.pid }),
        },
      });
    }
  };

  const writer: RunStateWriter = {
    runDir,
    apply(event: Event): Promise<void> {
      const task = pending.then(async () => {
        await assertLockStillHeld();
        await appendEvent(runDir, event);
        state = reduceRunState(state, event);
      });
      pending = task.then(
        () => undefined,
        () => undefined,
      );
      return task;
    },
    fold(events: readonly Event[]): void {
      state = foldRunStateEvents(events, header);
    },
    async settle(): Promise<void> {
      await pending;
    },
    snapshot(): RunState {
      return projectRunState(state);
    },
  };

  return writer;
}
