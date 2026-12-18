import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Event } from "../src/api/authoring.js";
import { appendEvent, createEvent, findAnsweredParallelBranches } from "../src/index.js";
import { hasSupportedRootParallelTrackRetryMetadata } from "../src/internal/execution/run-workflow/invocation/parallel-track.js";

const WORKFLOW_ID = "workflow-1";

// Fixtures share the production event constructor and append helper so the
// persisted trail matches the shape the runtime actually writes: a root branch
// event (no parent) plus direct children naming the root parent.
async function writeTrail(runDir: string, events: readonly Event[]): Promise<void> {
  for (const event of events) {
    await appendEvent(runDir, event);
  }
}

function branchCreated(runId: string, branchId: string, parentBranchId?: string): Event {
  return createEvent({
    runId,
    workflowId: WORKFLOW_ID,
    type: "branch.created",
    payload: {
      branchId,
      branchKey: branchId,
      ...(parentBranchId === undefined ? {} : { parentBranchId }),
      workflowId: WORKFLOW_ID,
      source: parentBranchId === undefined ? "" : "split root",
      failurePolicy: "fail-fast",
    },
  });
}

function branchWaiting(runId: string, branchId: string): Event {
  return createEvent({
    runId,
    workflowId: WORKFLOW_ID,
    type: "branch.statusChanged",
    payload: {
      branchId,
      status: "waiting",
      latestStepIndex: 1,
      wait: {
        stepId: "approval",
        waitId: "approval",
        message: "approve",
        artifactPaths: {
          requestFile: `steps/0001-approval/waits/approval/request.json`,
          answerFile: `answers/${branchId}.json`,
        },
      },
    },
  });
}

describe("findAnsweredParallelBranches (gap 4 routing)", () => {
  let tmpDir: string;
  beforeAll(async () => {
    tmpDir = await mkdtemp(join(tmpdir(), "fapb-"));
  });
  afterAll(async () => {
    await rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  });

  it("5 same-waitId branches: 3 answered reverse, 2 unanswered (waiting + completed)", async () => {
    const runDir = await mkdtemp(join(tmpDir, "run-"));
    const runId = "gap-4-run";
    await mkdir(join(runDir, "branches"), { recursive: true });
    await mkdir(join(runDir, "answers"), { recursive: true });

    const events = [
      createEvent({ runId, workflowId: WORKFLOW_ID, type: "workflow.started", payload: {} }),
      branchCreated(runId, "root"),
      ...["b1", "b2", "b3", "b4", "b5"].map((id) => branchCreated(runId, id, "root")),
      branchWaiting(runId, "b1"),
      branchWaiting(runId, "b2"),
      branchWaiting(runId, "b3"),
      branchWaiting(runId, "b4"),
      createEvent({
        runId,
        workflowId: WORKFLOW_ID,
        type: "branch.statusChanged",
        payload: { branchId: "b5", status: "done", latestStepIndex: 1 },
      }),
    ];
    await writeTrail(runDir, events);

    // b1, b2, b3 answered (answer artifacts present) — answer in reverse branch order
    for (const id of ["b3", "b2", "b1"]) {
      await writeFile(
        join(runDir, "answers", `${id}.json`),
        JSON.stringify({ approved: true }),
        "utf8",
      );
    }

    const answered = await findAnsweredParallelBranches(runDir);
    // 3 answered; order preserved from folded branches: b1, b2, b3
    expect(answered).toEqual(["b1", "b2", "b3"]);
    // b4 unanswered stays waiting (not in result)
    expect(answered).not.toContain("b4");
    // b5 completed sibling excluded
    expect(answered).not.toContain("b5");
    // The producer-shaped fixture also satisfies the sibling retry metadata guard.
    await expect(hasSupportedRootParallelTrackRetryMetadata(runDir)).resolves.toBe(true);
  });

  it("completed siblings produce no new dirs / no writes", async () => {
    const runDir = await mkdtemp(join(tmpDir, "run-dirs-"));
    const runId = "gap-4-dirs-run";
    await mkdir(join(runDir, "branches"), { recursive: true });
    const events = [
      createEvent({ runId, workflowId: WORKFLOW_ID, type: "workflow.started", payload: {} }),
      branchCreated(runId, "root"),
      branchCreated(runId, "done1", "root"),
      createEvent({
        runId,
        workflowId: WORKFLOW_ID,
        type: "branch.statusChanged",
        payload: { branchId: "done1", status: "done", latestStepIndex: 1 },
      }),
    ];
    await writeTrail(runDir, events);

    const before = await readdir(runDir);
    const answered = await findAnsweredParallelBranches(runDir);
    expect(answered).toEqual([]);
    // No new directories or files created: the run directory is exactly as the
    // fixture left it (a floating, unawaited readdir could not prove this).
    const after = await readdir(runDir);
    expect(after).toEqual(before);
    const dirs = (await readdir(runDir, { withFileTypes: true }))
      .filter((e: unknown) => (e as { isDirectory(): boolean }).isDirectory())
      .map((e: unknown) => (e as { name: string }).name);
    expect(dirs.sort()).toEqual(["branches"]);
  });

  it("sibling guard supports only one root split of direct children", async () => {
    const runDir = await mkdtemp(join(tmpDir, "run-guard-supported-"));
    const runId = "guard-supported-run";
    const events = [
      createEvent({ runId, workflowId: WORKFLOW_ID, type: "workflow.started", payload: {} }),
      branchCreated(runId, "root"),
      branchCreated(runId, "b1", "root"),
      branchCreated(runId, "b2", "root"),
      createEvent({
        runId,
        workflowId: WORKFLOW_ID,
        type: "branch.created",
        payload: {
          branchId: "c1",
          branchKey: "c1",
          parentBranchId: "b1",
          workflowId: WORKFLOW_ID,
          source: "nested split",
          failurePolicy: "fail-fast",
        },
      }),
    ];
    await writeTrail(runDir, events);

    // A nested (non-root) parent is rejected by the sibling guard.
    await expect(hasSupportedRootParallelTrackRetryMetadata(runDir, events)).resolves.toBe(false);

    const directDir = await mkdtemp(join(tmpDir, "run-guard-direct-"));
    const directEvents = [
      createEvent({ runId, workflowId: WORKFLOW_ID, type: "workflow.started", payload: {} }),
      branchCreated(runId, "root"),
      branchCreated(runId, "b1", "root"),
      branchCreated(runId, "b2", "root"),
    ];
    await writeTrail(directDir, directEvents);
    await expect(hasSupportedRootParallelTrackRetryMetadata(directDir)).resolves.toBe(true);

    const unsplitDir = await mkdtemp(join(tmpDir, "run-guard-unsplit-"));
    await writeTrail(unsplitDir, [
      createEvent({ runId, workflowId: WORKFLOW_ID, type: "workflow.started", payload: {} }),
      branchCreated(runId, "root"),
    ]);
    await expect(hasSupportedRootParallelTrackRetryMetadata(unsplitDir)).resolves.toBe(false);
  });
});
