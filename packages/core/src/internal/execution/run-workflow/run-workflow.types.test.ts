import { describe, expect, expectTypeOf, it } from "vitest";
import { createEvent } from "../../run-store/events/events.js";
import { deriveRunState } from "../../run-store/run-state/run-state.js";
import type { WaitingWait } from "../continuation/run-continuation/wait/wait.js";
import type { WaitResultDetails } from "./run-workflow.types.js";

/**
 * N-3: the wait record has one declaration. `WaitResultDetails` is the public
 * name of the wait protocol's `WaitingWait`; a compile-level assertion is
 * enough to keep a second declaration from reappearing, and the round trip
 * proves the record the scheduler emits is the record the fold returns.
 */
describe("wait result details", () => {
  it("is the wait protocol's one wait record", () => {
    expectTypeOf<WaitResultDetails>().toEqualTypeOf<WaitingWait>();
  });

  it("round-trips a persisted wait through the branch trail", () => {
    const branchId = "branch-root";
    const runId = "run-wait-record";
    const workflowId = "wait-record-round-trip";
    const wait: WaitResultDetails = {
      stepId: "approve",
      waitId: "approval",
      kind: "input",
      message: "Approve the change?",
      retryAfterSeconds: 30,
      artifactPaths: {
        requestFile: "steps/0001-approve/waits/approval/request.json",
        answerFile: "steps/0001-approve/waits/approval/answer.json",
      },
    };
    const created = createEvent({
      runId,
      workflowId,
      type: "branch.created",
      payload: {
        branchId,
        branchKey: "0",
        workflowId,
        source: "test",
        failurePolicy: "fail-fast",
      },
    });
    const changed = createEvent({
      runId,
      workflowId,
      type: "branch.statusChanged",
      payload: {
        branchId,
        status: "waiting",
        latestStepIndex: 1,
        latestStepId: wait.stepId,
        wait,
      },
    });
    const state = deriveRunState([created, changed]);
    const branch = state.branches.find((candidate) => candidate.branchId === branchId);
    expect(branch?.wait).toEqual(wait);
  });
});
