import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { findAnsweredParallelBranches } from "./parallel-track.js";

function eventLine(options: {
  readonly id: string;
  readonly type: string;
  readonly runId: string;
  readonly payload: Record<string, unknown>;
}): string {
  return JSON.stringify({
    id: options.id,
    runId: options.runId,
    workflowId: "workflow-1",
    type: options.type,
    timestamp: "2026-01-01T00:00:00.000Z",
    schemaVersion: "v0",
    payload: options.payload,
  });
}

function branchCreated(runId: string, branchId: string): string {
  return eventLine({
    id: `created-${branchId}`,
    type: "branch.created",
    runId,
    payload: {
      branchId,
      branchKey: branchId,
      parentBranchId: "root",
      workflowId: "workflow-1",
      source: "split root",
      failurePolicy: "fail-fast",
    },
  });
}

function branchWaiting(runId: string, branchId: string): string {
  return eventLine({
    id: `waiting-${branchId}`,
    type: "branch.statusChanged",
    runId,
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

    const lines = [
      eventLine({ id: "started", type: "workflow.started", runId, payload: {} }),
      ...["b1", "b2", "b3", "b4", "b5"].map((id) => branchCreated(runId, id)),
      branchWaiting(runId, "b1"),
      branchWaiting(runId, "b2"),
      branchWaiting(runId, "b3"),
      branchWaiting(runId, "b4"),
      eventLine({
        id: "done-b5",
        type: "branch.statusChanged",
        runId,
        payload: { branchId: "b5", status: "done", latestStepIndex: 1 },
      }),
    ];
    await writeFile(join(runDir, "events.jsonl"), `${lines.join("\n")}\n`, "utf8");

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
  });

  it("completed siblings produce no new dirs / no writes", async () => {
    const runDir = await mkdtemp(join(tmpDir, "run-dirs-"));
    const runId = "gap-4-dirs-run";
    await mkdir(join(runDir, "branches"), { recursive: true });
    const lines = [
      eventLine({ id: "started", type: "workflow.started", runId, payload: {} }),
      branchCreated(runId, "done1"),
      eventLine({
        id: "done-done1",
        type: "branch.statusChanged",
        runId,
        payload: { branchId: "done1", status: "done", latestStepIndex: 1 },
      }),
    ];
    await writeFile(join(runDir, "events.jsonl"), `${lines.join("\n")}\n`, "utf8");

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
});
