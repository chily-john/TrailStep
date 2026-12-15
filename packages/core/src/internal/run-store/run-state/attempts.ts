import type { Failure } from "../../../contracts/failures/failures.js";
import type { RunState } from "../../../contracts/run-state/run-state.types.js";

interface AttemptBudgetInput {
  readonly branchId: string;
  readonly stepId: string;
}

interface AttemptBudget {
  /** 1-based ordinal of the current `step.started` for this branch+step pair. */
  readonly occurrence: number;
  /** Budget already consumed for this occurrence. */
  readonly failures: number;
  readonly lastFailure?: Failure;
  readonly nextAttempt: number;
}

/**
 * The single attempt/retry accounting derivation, consulting the folded run
 * state rather than re-reading the trail per step start. The key is
 * (branchId, stepId) within the current lifecycle cycle; `occurrence` scopes a
 * looped/re-invoked step id so a second invocation gets a fresh budget, and
 * branch scoping keeps parallel branches from sharing one budget.
 */
export function attemptBudget(state: RunState, input: AttemptBudgetInput): AttemptBudget {
  const record = state.attempts.find(
    (attempt) => attempt.branchId === input.branchId && attempt.stepId === input.stepId,
  );
  if (record?.closed === true) {
    return {
      occurrence: record.occurrence + 1,
      failures: 0,
      nextAttempt: 1,
    };
  }
  const failures = record?.failures ?? 0;
  return {
    occurrence: record?.occurrence ?? 1,
    failures,
    ...(record?.lastFailure === undefined ? {} : { lastFailure: record.lastFailure }),
    nextAttempt: failures + 1,
  };
}
