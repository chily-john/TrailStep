import { mkdir, mkdtemp, readFile, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";

import { describe, expect, it } from "vitest";

import { appendEvent, readRunEvents } from "../../../run-store/artifacts/artifacts.js";
import { createEvent } from "../../../run-store/events/events.js";
import { acquireRunLockForCreatedRun } from "./initialization.js";
import { initializeRun } from "./initialize-run.js";

const workflow = {
  id: "initialize-run-workflow",
  start() {
    throw new Error("not used");
  },
};

describe("initializeRun", () => {
  it("stages the first workflow.started event for a new run directory", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-initialize-run-"));

    const initialized = await initializeRun({
      workflow,
      input: { value: "staged" },
      runName: "new-run",
      cwd,
    });

    expect(initialized.runId).toBe("new-run");
    expect(basename(initialized.runDir)).toBe("new-run");
    expect(initialized.previousEvents).toHaveLength(1);
    expect(initialized.previousEvents[0]).toMatchObject({
      runId: "new-run",
      workflowId: workflow.id,
      type: "workflow.started",
      schemaVersion: "v0",
      payload: { input: { value: "staged" } },
    });
    const persisted = await readRunEvents(initialized.runDir);
    expect(persisted).toEqual(initialized.previousEvents);
  });

  it("does not write a track.json when creating a new run", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-initialize-track-"));

    const initialized = await initializeRun({
      workflow,
      input: {},
      runName: "new-event-run",
      cwd,
      scheduler: { workers: 2 },
    });

    const events = await readRunEvents(initialized.runDir);
    expect(events.map((event) => event.type)).toEqual(["workflow.started"]);
    expect(events[0]?.payload.provenance).toEqual({
      schemaVersion: 1,
      projectCwd: cwd,
      executionCwd: cwd,
    });
    await expect(readFile(join(initialized.runDir, "track.json"), "utf8")).rejects.toMatchObject({
      code: "ENOENT",
    });
  });

  it.each(["resume", "retry", "continue"] as const)(
    "preserves an existing legacy track.json when %s reuses a run directory",
    async (mode) => {
      const cwd = await mkdtemp(join(tmpdir(), `trailstep-initialize-${mode}-`));
      const created = await initializeRun({
        workflow,
        input: {},
        runName: `existing-${mode}-run`,
        cwd,
      });

      const existingTrack = {
        runId: created.runId,
        workflowId: workflow.id,
        status: "completed",
        workers: 1,
        failurePolicy: "fail-fast",
        rootBranchId: "root",
        splitOccurred: false,
        branches: ["root"],
        ownerPid: 424242,
        lastTimestamp: "2026-01-01T00:00:00.000Z",
      };
      const trackPath = join(created.runDir, "track.json");
      const trackContents = `${JSON.stringify(existingTrack, null, 2)}\n`;
      await writeFile(trackPath, trackContents, "utf8");

      const initialized =
        mode === "resume"
          ? await initializeRun({ workflow, resume: { runDir: created.runDir } })
          : mode === "retry"
            ? await initializeRun({
                workflow,
                retry: { runDir: created.runDir, kind: "manual" },
              })
            : await initializeRun({ workflow, continue: { runDir: created.runDir } });

      expect(initialized.runDir).toBe(created.runDir);
      expect(initialized.previousEvents).toEqual(created.previousEvents);
      await expect(readFile(trackPath, "utf8")).resolves.toBe(trackContents);
    },
  );

  it("returns the existing run directory and previous events for resume", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-initialize-resume-"));
    const created = await initializeRun({ workflow, input: {}, runName: "resume-run", cwd });
    const stepStarted = createEvent({
      runId: created.runId,
      workflowId: workflow.id,
      stepId: "work",
      type: "step.started",
      payload: { branchId: "root" },
    });
    await appendEvent(created.runDir, stepStarted);

    const initialized = await initializeRun({
      workflow,
      resume: { runDir: created.runDir },
    });

    expect(initialized.runId).toBe(created.runId);
    expect(initialized.runName).toBe(created.runId);
    expect(initialized.runDir).toBe(created.runDir);
    expect(initialized.previousEvents).toEqual([...created.previousEvents, stepStarted]);
  });

  it("rolls back a fresh run directory whose trail is exactly the staged workflow.started", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-initialize-rollback-staged-"));
    const created = await initializeRun({
      workflow,
      input: {},
      runName: "rollback-staged-run",
      cwd,
    });
    // A directory at run.lock makes the atomic lock write fail after setup.
    await mkdir(join(created.runDir, "run.lock"));

    await expect(
      acquireRunLockForCreatedRun({
        runDir: created.runDir,
        runId: created.runId,
        createdRunDir: created.runDir,
      }),
    ).rejects.toThrow(/Could not write the run lock/);
    await expect(stat(created.runDir)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("keeps a fresh run directory once its trail has more than the staged workflow.started", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-initialize-rollback-extra-"));
    const created = await initializeRun({
      workflow,
      input: {},
      runName: "rollback-extra-run",
      cwd,
    });
    const extra = createEvent({
      runId: created.runId,
      workflowId: workflow.id,
      type: "step.started",
      payload: { branchId: "root" },
    });
    await appendEvent(created.runDir, extra);
    await mkdir(join(created.runDir, "run.lock"));

    await expect(
      acquireRunLockForCreatedRun({
        runDir: created.runDir,
        runId: created.runId,
        createdRunDir: created.runDir,
      }),
    ).rejects.toThrow(/Could not write the run lock/);
    await expect(stat(created.runDir)).resolves.toBeDefined();
    await expect(readRunEvents(created.runDir)).resolves.toHaveLength(2);
  });
});
