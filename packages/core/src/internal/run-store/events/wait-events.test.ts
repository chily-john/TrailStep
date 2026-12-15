import { describe, expect, it } from "vitest";

import type { Event } from "../../../contracts/events/events.types.js";
import {
  findLatestPendingWait,
  findPendingWaitsById,
  listPendingWaits,
  listWaitCancellationAmbiguities,
  resolveWaitAnswerTarget,
  waitEventBranchId,
} from "./wait-events.js";

function waitEvent(
  type: "wait.started" | "wait.satisfied" | "wait.failed",
  options: {
    readonly waitId: string;
    readonly branchId?: string;
    readonly stepId?: string;
    readonly answerFile?: string;
    readonly requestFile?: string;
  },
): Event {
  return {
    id: `${type}-${options.waitId}-${options.branchId ?? "root"}`,
    runId: "run-1",
    workflowId: "workflow-1",
    stepId: options.stepId ?? "step-1",
    timestamp: "2026-01-02T03:04:05.678Z",
    schemaVersion: "v0",
    type,
    payload: {
      waitId: options.waitId,
      ...(options.branchId === undefined ? {} : { branchId: options.branchId }),
      ...(options.answerFile === undefined && options.requestFile === undefined
        ? {}
        : {
            artifactPaths: {
              ...(options.requestFile === undefined ? {} : { requestFile: options.requestFile }),
              ...(options.answerFile === undefined ? {} : { answerFile: options.answerFile }),
            },
          }),
    },
  };
}

function stepCancelledEvent(options: {
  readonly stepId: string;
  readonly branchId?: string;
}): Event {
  return {
    id: `step.cancelled-${options.stepId}-${options.branchId ?? "unscoped"}`,
    runId: "run-1",
    workflowId: "workflow-1",
    stepId: options.stepId,
    timestamp: "2026-01-02T03:04:05.678Z",
    schemaVersion: "v0",
    type: "step.cancelled",
    payload: {
      ...(options.branchId === undefined ? {} : { branchId: options.branchId }),
      reason: "cancelled in test",
    },
  };
}

describe("wait event helpers", () => {
  it("finds every pending wait with the given id", () => {
    const events = [
      waitEvent("wait.started", { waitId: "w1", branchId: "a", answerFile: "answers/a.json" }),
      waitEvent("wait.started", { waitId: "w1", branchId: "b", answerFile: "answers/b.json" }),
      waitEvent("wait.satisfied", { waitId: "w1", branchId: "b", answerFile: "answers/b.json" }),
    ];

    const pending = findPendingWaitsById(events, "w1");
    expect(pending).toHaveLength(1);
    expect(waitEventBranchId(pending[0] as Event)).toBe("a");
  });

  it("finds the latest pending wait", () => {
    const events = [
      waitEvent("wait.started", { waitId: "w1", answerFile: "answers/a.json" }),
      waitEvent("wait.started", { waitId: "w2", answerFile: "answers/b.json" }),
    ];
    expect(findLatestPendingWait(events)?.payload.waitId).toBe("w2");
  });

  it("finds the latest pending wait scoped to a branch", () => {
    const events = [
      waitEvent("wait.started", {
        waitId: "approval",
        branchId: "a",
        answerFile: "answers/a.json",
      }),
      waitEvent("wait.started", {
        waitId: "approval",
        branchId: "b",
        answerFile: "answers/b.json",
      }),
      waitEvent("wait.satisfied", {
        waitId: "approval",
        branchId: "b",
        answerFile: "answers/b.json",
      }),
    ];

    expect(findLatestPendingWait(events, "a")?.payload.branchId).toBe("a");
    expect(findLatestPendingWait(events, "b")).toBeUndefined();
  });

  it("treats events without a branch as the root branch", () => {
    expect(waitEventBranchId(waitEvent("wait.started", { waitId: "w1" }))).toBe("root");
  });

  it("lists a single pending wait", () => {
    const wait = waitEvent("wait.started", { waitId: "w1", answerFile: "answers/a.json" });

    expect(listPendingWaits([wait])).toEqual([wait]);
  });

  it("drops a wait resolved by wait.satisfied", () => {
    const started = waitEvent("wait.started", { waitId: "w1", answerFile: "answers/a.json" });
    const satisfied = waitEvent("wait.satisfied", { waitId: "w1", answerFile: "answers/a.json" });

    expect(listPendingWaits([started, satisfied])).toEqual([]);
  });

  it("drops a wait resolved by wait.failed", () => {
    const started = waitEvent("wait.started", { waitId: "w1", answerFile: "answers/a.json" });
    const failed = waitEvent("wait.failed", { waitId: "w1", answerFile: "answers/a.json" });

    expect(listPendingWaits([started, failed])).toEqual([]);
  });

  it("keeps two same-waitId waits on different branches distinct", () => {
    const branchA = waitEvent("wait.started", {
      waitId: "approval",
      branchId: "a",
      answerFile: "answers/a.json",
    });
    const branchB = waitEvent("wait.started", {
      waitId: "approval",
      branchId: "b",
      answerFile: "answers/b.json",
    });

    expect(listPendingWaits([branchA, branchB])).toEqual([branchA, branchB]);
  });

  it("returns only the later wait when an earlier same-id wait was already resolved", () => {
    const first = waitEvent("wait.started", { waitId: "w1", answerFile: "answers/a.json" });
    const satisfied = waitEvent("wait.satisfied", { waitId: "w1", answerFile: "answers/a.json" });
    const second = waitEvent("wait.started", { waitId: "w1", answerFile: "answers/a.json" });

    expect(listPendingWaits([first, satisfied, second])).toEqual([second]);
  });

  it("drops a root wait terminated by a later root step cancellation", () => {
    const started = waitEvent("wait.started", { waitId: "approval", stepId: "ask" });
    const cancelled = stepCancelledEvent({ stepId: "ask" });

    expect(listPendingWaits([started, cancelled])).toEqual([]);
    expect(findPendingWaitsById([started, cancelled], "approval")).toEqual([]);
    expect(findLatestPendingWait([started, cancelled])).toBeUndefined();
  });

  it("treats an explicit root cancellation as matching an implicit root wait", () => {
    const started = waitEvent("wait.started", { waitId: "approval", stepId: "ask" });
    const cancelled = stepCancelledEvent({ stepId: "ask", branchId: "root" });

    expect(listPendingWaits([started, cancelled])).toEqual([]);
  });

  it("ignores a step cancellation that precedes every wait", () => {
    const cancelled = stepCancelledEvent({ stepId: "ask" });
    const started = waitEvent("wait.started", { waitId: "approval", stepId: "ask" });

    expect(listPendingWaits([cancelled])).toEqual([]);
    expect(listPendingWaits([cancelled, started])).toEqual([started]);
  });

  it("keeps waits for other steps pending when a step is cancelled", () => {
    const askWait = waitEvent("wait.started", { waitId: "approval", stepId: "ask" });
    const reviewWait = waitEvent("wait.started", { waitId: "verdict", stepId: "review" });
    const cancelled = stepCancelledEvent({ stepId: "ask" });

    expect(listPendingWaits([askWait, reviewWait, cancelled])).toEqual([reviewWait]);
  });

  it("resolves only the cancelled branch for the same wait id", () => {
    const branchA = waitEvent("wait.started", {
      waitId: "approval",
      branchId: "a",
      answerFile: "answers/a.json",
    });
    const branchB = waitEvent("wait.started", {
      waitId: "approval",
      branchId: "b",
      answerFile: "answers/b.json",
    });
    const cancelledA = stepCancelledEvent({ stepId: "step-1", branchId: "a" });

    expect(listPendingWaits([branchA, branchB, cancelledA])).toEqual([branchB]);
    expect(findPendingWaitsById([branchA, branchB, cancelledA], "approval")).toEqual([branchB]);
    expect(findLatestPendingWait([branchA, branchB, cancelledA], "a")).toBeUndefined();
    expect(findLatestPendingWait([branchA, branchB, cancelledA], "b")).toBe(branchB);
  });

  it("keeps a new wait started after a cancellation in the same step and branch", () => {
    const first = waitEvent("wait.started", {
      waitId: "approval",
      branchId: "a",
      answerFile: "answers/a.json",
    });
    const cancelled = stepCancelledEvent({ stepId: "step-1", branchId: "a" });
    const second = waitEvent("wait.started", {
      waitId: "approval",
      branchId: "a",
      answerFile: "answers/a.json",
    });

    expect(listPendingWaits([first, cancelled, second])).toEqual([second]);
  });

  it("keeps a new branch wait started after a legacy unscoped cancellation", () => {
    const first = waitEvent("wait.started", {
      waitId: "approval",
      branchId: "a",
      answerFile: "answers/a.json",
    });
    const legacyCancelled = stepCancelledEvent({ stepId: "step-1" });
    const second = waitEvent("wait.started", {
      waitId: "approval",
      branchId: "a",
      answerFile: "answers/a.json",
    });

    expect(listPendingWaits([first, legacyCancelled, second])).toEqual([second]);
    // The first wait still cannot be attributed to branch-a, but the genuinely
    // new wait after the cancellation stays pending.
    expect(listWaitCancellationAmbiguities([first, legacyCancelled, second])).toEqual([
      { wait: first, cancellation: legacyCancelled },
    ]);
  });

  it("keeps a satisfied or failed wait resolved after a later cancellation", () => {
    const satisfiedWait = waitEvent("wait.started", {
      waitId: "one",
      answerFile: "answers/one.json",
    });
    const satisfied = waitEvent("wait.satisfied", {
      waitId: "one",
      answerFile: "answers/one.json",
    });
    const failedWait = waitEvent("wait.started", {
      waitId: "two",
      answerFile: "answers/two.json",
    });
    const failed = waitEvent("wait.failed", {
      waitId: "two",
      answerFile: "answers/two.json",
    });
    const cancelled = stepCancelledEvent({ stepId: "step-1" });

    expect(listPendingWaits([satisfiedWait, satisfied, failedWait, failed, cancelled])).toEqual([]);
  });

  it("withholds a branch wait from pending when only a legacy unscoped cancellation exists", () => {
    const branchWait = waitEvent("wait.started", {
      waitId: "approval",
      branchId: "a",
      answerFile: "answers/a.json",
    });
    const legacyCancelled = stepCancelledEvent({ stepId: "step-1" });

    expect(listPendingWaits([branchWait, legacyCancelled])).toEqual([]);
    expect(findPendingWaitsById([branchWait, legacyCancelled], "approval")).toEqual([]);
    expect(listWaitCancellationAmbiguities([branchWait, legacyCancelled])).toEqual([
      { wait: branchWait, cancellation: legacyCancelled },
    ]);
  });

  it("does not treat an explicit root cancellation as ambiguous for a branch wait", () => {
    const branchWait = waitEvent("wait.started", {
      waitId: "approval",
      branchId: "a",
      answerFile: "answers/a.json",
    });
    const rootCancelled = stepCancelledEvent({ stepId: "step-1", branchId: "root" });

    expect(listPendingWaits([branchWait, rootCancelled])).toEqual([branchWait]);
    expect(listWaitCancellationAmbiguities([branchWait, rootCancelled])).toEqual([]);
  });

  it("resolves an ambiguous legacy cancellation branch wait once its branch cancels", () => {
    const branchWait = waitEvent("wait.started", {
      waitId: "approval",
      branchId: "a",
      answerFile: "answers/a.json",
    });
    const legacyCancelled = stepCancelledEvent({ stepId: "step-1" });
    const branchCancelled = stepCancelledEvent({ stepId: "step-1", branchId: "a" });

    expect(listPendingWaits([branchWait, legacyCancelled, branchCancelled])).toEqual([]);
    expect(listWaitCancellationAmbiguities([branchWait, legacyCancelled, branchCancelled])).toEqual(
      [],
    );
  });

  it("resolves a unique pending wait target with its run-relative artifacts", () => {
    const wait = waitEvent("wait.started", {
      waitId: "approval",
      stepId: "publish",
      requestFile: "steps/0001-publish/waits/approval/request.json",
      answerFile: "steps/0001-publish/waits/approval/answer.json",
    });

    expect(resolveWaitAnswerTarget({ events: [wait], waitId: "approval" })).toEqual({
      status: "found",
      wait,
      waitId: "approval",
      branchId: "root",
      answerFile: "steps/0001-publish/waits/approval/answer.json",
      requestFile: "steps/0001-publish/waits/approval/request.json",
    });
  });

  it("lists the candidate branches for an ambiguous wait id", () => {
    const events = [
      waitEvent("wait.started", {
        waitId: "approval",
        branchId: "branch-a",
        answerFile: "answers/a.json",
      }),
      waitEvent("wait.started", {
        waitId: "approval",
        branchId: "branch-b",
        answerFile: "answers/b.json",
      }),
    ];

    expect(resolveWaitAnswerTarget({ events, waitId: "approval" })).toEqual({
      status: "ambiguous",
      waitId: "approval",
      count: 2,
      branchIds: ["branch-a", "branch-b"],
    });
    expect(
      resolveWaitAnswerTarget({ events, waitId: "approval", branchId: "branch-b" }),
    ).toMatchObject({ status: "found", branchId: "branch-b" });
  });

  it("reports not-found, legacy-cancel-ambiguous and no-answer-artifact targets", () => {
    const resolved = waitEvent("wait.satisfied", {
      waitId: "approval",
      answerFile: "answers/a.json",
    });
    expect(resolveWaitAnswerTarget({ events: [resolved], waitId: "approval" })).toEqual({
      status: "not-found",
      waitId: "approval",
    });

    const branchWait = waitEvent("wait.started", {
      waitId: "approval",
      branchId: "branch-a",
      answerFile: "answers/a.json",
    });
    const legacyCancelled = stepCancelledEvent({ stepId: "step-1" });
    expect(
      resolveWaitAnswerTarget({ events: [branchWait, legacyCancelled], waitId: "approval" }),
    ).toEqual({
      status: "legacy-cancel-ambiguous",
      waitId: "approval",
      branchIds: ["branch-a"],
    });

    const artifactless = waitEvent("wait.started", { waitId: "check-1" });
    expect(resolveWaitAnswerTarget({ events: [artifactless], waitId: "check-1" })).toEqual({
      status: "no-answer-artifact",
      waitId: "check-1",
      branchId: "root",
    });
  });

  it("only resolves waits in the current lifecycle cycle", () => {
    const oldWait = waitEvent("wait.started", {
      waitId: "approval",
      answerFile: "answers/old.json",
    });
    const events = [
      oldWait,
      {
        ...waitEvent("wait.started", { waitId: "other" }),
        id: "workflow.cancelled",
        type: "workflow.cancelled" as const,
      },
      {
        ...waitEvent("wait.started", { waitId: "other-2" }),
        id: "workflow.resumed",
        type: "workflow.resumed" as const,
      },
    ];

    expect(resolveWaitAnswerTarget({ events, waitId: "approval" })).toEqual({
      status: "not-found",
      waitId: "approval",
    });
  });

  it("drops a branch wait on the crash window before workflow.cancelled", () => {
    const branchWait = waitEvent("wait.started", {
      waitId: "approval",
      branchId: "a",
      answerFile: "answers/a.json",
    });
    const cancelled = stepCancelledEvent({ stepId: "step-1", branchId: "a" });

    // No workflow.cancelled follows: the branch step cancellation alone must
    // make the wait unanswerable in a crash-window trail.
    expect(listPendingWaits([branchWait, cancelled])).toEqual([]);
  });
});
