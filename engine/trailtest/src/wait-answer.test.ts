import { existsSync } from "node:fs";
import { join } from "node:path";

import { authoring, runWorkflow } from "@trailstep/core";
import { describe, expect, it } from "vitest";

import {
  answerPendingWait,
  readPendingWait,
  tmpProject,
  WaitAnswerError,
  waitFor,
} from "./index.js";

const waitingWorkflow: authoring.Workflow<{ task: string }, { approved: boolean }> = {
  id: "trailtest-wait-answer",
  inputShape: { task: "string" },
  outputShape: { approved: "boolean" },
  start(input: { task: string }) {
    return authoring
      .step({ id: "approval" })
      .wait({
        id: "approval",
        kind: "input",
        message: "Approve?",
        output: { approved: "boolean" },
      })
      .do(({ waits }) => authoring.done({ approved: waits.approval?.approved === true }))(input);
  },
};

async function startWaitingRun(runName: string): Promise<string> {
  const cwd = tmpProject("trailtest-wait-answer-");
  const result = await runWorkflow({
    workflow: waitingWorkflow,
    input: { task: "ship" },
    runName,
    cwd,
  });
  if (result.status !== "waiting") {
    throw new Error(`expected waiting run, got ${result.status}`);
  }
  return result.runDir;
}

describe("waitFor", () => {
  it("returns the first truthy predicate value and times out with a label", async () => {
    let attempts = 0;
    const value = await waitFor(
      () => {
        attempts += 1;
        return attempts >= 3 ? "ready" : undefined;
      },
      { timeoutMs: 1_000, intervalMs: 1 },
    );
    expect(value).toBe("ready");
    expect(attempts).toBe(3);

    await expect(
      waitFor(() => false, { timeoutMs: 20, intervalMs: 5, label: "never" }),
    ).rejects.toThrow(/Timed out after 20ms while waiting for never/u);
  });
});

describe("wait/answer helpers", () => {
  it("reads a pending wait, persists a schema-valid answer, and continues the run", async () => {
    const runDir = await startWaitingRun("answer-roundtrip");

    const pending = await readPendingWait({ runDir, waitId: "approval", timeoutMs: 500 });
    expect(pending).toMatchObject({
      runDir,
      waitId: "approval",
      kind: "input",
      question: "Approve?",
      request: {
        stepId: "approval",
        waitId: "approval",
        kind: "input",
        outputSchema: expect.objectContaining({ type: "object" }),
      },
    });
    expect(pending.answerFile).toContain("answer.json");

    // Branch lookup addresses the same wait and rejects a non-matching branch.
    await expect(
      readPendingWait({
        runDir,
        waitId: "approval",
        branchId: pending.branchId,
        timeoutMs: 200,
      }),
    ).resolves.toMatchObject({ waitId: "approval", branchId: pending.branchId });
    await expect(
      readPendingWait({ runDir, waitId: "approval", branchId: "other-branch", timeoutMs: 20 }),
    ).rejects.toThrow(/Timed out/u);

    const answered = await answerPendingWait({
      runDir,
      waitId: "approval",
      branchId: pending.branchId,
      answer: { approved: true },
      timeoutMs: 500,
    });
    expect(answered.persisted).toMatchObject({
      status: "persisted",
      answerFile: pending.answerFile,
    });
    expect(answered.answer).toEqual({ approved: true });
    expect(existsSync(join(runDir, pending.answerFile))).toBe(true);

    const continued = await runWorkflow({
      workflow: waitingWorkflow,
      continue: { runDir },
      cwd: tmpProject("trailtest-wait-answer-cwd-"),
    });
    expect(continued.status).toBe("success");
    if (continued.status === "success") {
      expect(continued.output).toEqual({ approved: true });
    }
  });

  it("rejects a schema-invalid answer before writing any answer file", async () => {
    const runDir = await startWaitingRun("answer-schema-reject");
    const pending = await readPendingWait({ runDir, waitId: "approval", timeoutMs: 500 });

    await expect(
      answerPendingWait({
        runDir,
        waitId: "approval",
        answer: { approved: "not-a-boolean" },
        timeoutMs: 500,
      }),
    ).rejects.toMatchObject({
      name: "WaitAnswerError",
      reason: "invalid-answer",
    });
    await expect(
      answerPendingWait({
        runDir,
        waitId: "approval",
        answer: { approved: "not-a-boolean" },
        timeoutMs: 500,
      }),
    ).rejects.toBeInstanceOf(WaitAnswerError);
    expect(existsSync(join(runDir, pending.answerFile))).toBe(false);

    const answered = await answerPendingWait({
      runDir,
      waitId: "approval",
      answer: { approved: false },
      timeoutMs: 500,
    });
    expect(answered.persisted.answerFile).toBe(pending.answerFile);
  });
});
