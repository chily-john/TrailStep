import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, expectTypeOf, it } from "vitest";
import type { WaitingWait } from "../continuation/run-continuation/wait/wait.js";
import type { WaitResultDetails } from "./run-workflow.types.js";
import type { BranchState, BranchStateJson } from "./scheduler/scheduler.types.js";
import { branchFromJson, persistBranch, persistBranchWait } from "./scheduler/track-state.js";

/**
 * N-3: the wait record has one declaration. `WaitResultDetails` is the public
 * name of the wait protocol's `WaitingWait`; a compile-level assertion is
 * enough to keep a second declaration from reappearing, and the round trip
 * proves the record the scheduler persists is the record the reader returns.
 */
describe("wait result details", () => {
  it("is the wait protocol's one wait record", () => {
    expectTypeOf<WaitResultDetails>().toEqualTypeOf<WaitingWait>();
  });

  it("round-trips a persisted wait through branches/<branchId>.json", async () => {
    const runDir = await mkdtemp(join(tmpdir(), "trailstep-wait-record-"));
    const branchId = "branch-root";
    const branch: BranchState = {
      branchId,
      workflowId: "wait-record-round-trip",
      source: "test",
      status: "queued",
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
      latestStepIndex: 0,
    };
    await persistBranch(runDir, branch);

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
    await persistBranchWait(runDir, { branchId, stepId: wait.stepId, stepIndex: 1, wait });

    const persisted = JSON.parse(
      await readFile(join(runDir, "branches", `${branchId}.json`), "utf8"),
    ) as BranchStateJson;
    expect(persisted.wait).toEqual(wait);
    expect(branchFromJson(persisted).wait).toEqual(wait);
  });
});
