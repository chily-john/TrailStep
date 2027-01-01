import { describe, expect, it } from "vitest";

import { buildCellInput, dispatchEvidenceEntry, mapCellResult } from "./cell-mapping.js";
import type { OrchestratorPreparedTask, OrchestratorRunConfig } from "./schema.js";

const task: OrchestratorPreparedTask = {
  id: "review-task",
  profile: "reviewer",
  task: "Review the change.",
  worktree: false,
  branchId: "branch-review",
};

const run: OrchestratorRunConfig = {
  request: "Review the change.",
  maxActions: 4,
  architecture: "## Project architecture\n\nCHARTER_TOKEN",
  verification: "## Project verification contract\n\nVERIFY_TOKEN",
  verificationContract: {
    schemaVersion: 1,
    source: "file",
    commands: { edit: "pnpm lint", focusedTests: "pnpm test" },
  },
};

describe("orchestrator cell result mapping", () => {
  it("carries findings and checks while preserving absence", () => {
    const withoutEvidence = mapCellResult(task, {
      output: { status: "completed", summary: "Review done.", changedFiles: ["src/a.ts"] },
    });
    expect(withoutEvidence.output).toBeDefined();
    expect(Object.hasOwn(withoutEvidence.output ?? {}, "findings")).toBe(false);
    expect(Object.hasOwn(withoutEvidence.output ?? {}, "checks")).toBe(false);

    const withEvidence = mapCellResult(task, {
      output: {
        status: "completed",
        summary: "Review done.",
        findings: [{ severity: "blocking", summary: "Missing test" }],
        checks: [{ command: "pnpm lint", passed: true, provenance: "cell" }],
        changedFiles: ["src/a.ts"],
        questionsAsked: 0,
        turns: 1,
      },
    });
    expect(withEvidence.output?.findings).toEqual([
      { severity: "blocking", summary: "Missing test" },
    ]);
    expect(withEvidence.output?.checks).toEqual([
      { command: "pnpm lint", passed: true, provenance: "cell" },
    ]);

    const explicitEmpty = mapCellResult(task, {
      output: { status: "completed", summary: "Done.", findings: [], checks: [] },
    });
    expect(explicitEmpty.output?.findings).toEqual([]);
    expect(explicitEmpty.output?.checks).toEqual([]);
  });

  it("bounds mapped and durable evidence fields at write time", () => {
    const manyFindings = Array.from({ length: 25 }, (_, index) => ({
      severity: "advisory" as const,
      summary: `Finding ${index}`,
    }));
    const manyChecks = Array.from({ length: 25 }, (_, index) => ({
      command: `pnpm test ${index}`,
      passed: true,
      provenance: "cell" as const,
    }));
    const mapped = mapCellResult(task, {
      output: {
        status: "completed",
        summary: "Done.",
        findings: manyFindings,
        checks: manyChecks,
        changedFiles: Array.from({ length: 60 }, (_, index) => `src/f${index}.ts`),
        worktreePath: "w".repeat(900),
        questionsAsked: 0,
        turns: 1,
      },
    });
    expect(mapped.output?.findings).toHaveLength(20);
    expect(mapped.output?.checks).toHaveLength(20);
    expect(mapped.output?.changedFiles).toHaveLength(50);
    expect(mapped.output?.worktreePath?.length).toBeLessThanOrEqual(520);

    const entry = dispatchEvidenceEntry(2, 1, [mapped]);
    expect(entry).toMatchObject({
      kind: "dispatch_result",
      actionSequence: 2,
      dispatchRound: 1,
    });
    expect(entry.cells[0]).toMatchObject({
      taskId: "review-task",
      profile: "reviewer",
      branchId: "branch-review",
      outcome: "completed",
      outputStatus: "completed",
    });
    expect(entry.cells[0]?.findings).toHaveLength(20);
    expect(entry.cells[0]?.checks).toHaveLength(20);
    expect(entry.cells[0]?.changedFiles).toHaveLength(50);
    expect(entry.cells[0]?.changedFiles[0]?.length).toBeLessThanOrEqual(500);
    expect(entry.cells[0]?.worktreePath?.length).toBe(500);

    const absent = dispatchEvidenceEntry(2, 2, [
      mapCellResult(task, { output: { status: "completed", summary: "Done." } }),
    ]);
    expect(Object.hasOwn(absent.cells[0] ?? {}, "findings")).toBe(false);
    expect(Object.hasOwn(absent.cells[0] ?? {}, "checks")).toBe(false);
    expect(absent.cells[0]?.changedFiles).toEqual([]);
  });

  it("forwards the rendered verification section into the dispatched cell input", () => {
    const input = buildCellInput(run, task);
    expect(input.verification).toBe(run.verification);
    expect(input.architecture).toBe(run.architecture);
    expect(input.task).toBe(task.task);
  });
});
