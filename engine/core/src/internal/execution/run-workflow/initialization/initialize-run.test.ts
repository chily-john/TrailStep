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
      payload: { input: { value: "staged" }, runName: "new-run" },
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
    expect(events[0]?.payload.runName).toBe("new-event-run");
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

  it("stages the requested base runName before a collision suffix and preserves it across continuation", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-initialize-collision-"));
    const first = await initializeRun({ workflow, input: {}, runName: "collision-run", cwd });
    const second = await initializeRun({ workflow, input: {}, runName: "collision-run", cwd });

    expect(first.runId).toBe("collision-run");
    expect(second.runId).toBe("collision-run-2");
    expect(second.runName).toBe("collision-run");
    expect(second.previousEvents[0]?.payload).toMatchObject({ runName: "collision-run" });
    const eventsPath = join(second.runDir, "events.jsonl");
    const bytesBefore = await readFile(eventsPath, "utf8");

    for (const mode of ["resume", "retry", "continue"] as const) {
      const continued =
        mode === "resume"
          ? await initializeRun({ workflow, resume: { runDir: second.runDir } })
          : mode === "retry"
            ? await initializeRun({
                workflow,
                retry: { runDir: second.runDir, kind: "manual" },
              })
            : await initializeRun({ workflow, continue: { runDir: second.runDir } });

      expect(continued.runId).toBe("collision-run-2");
      expect(continued.runName).toBe("collision-run");
      expect(continued.previousEvents).toEqual(second.previousEvents);
      await expect(readFile(eventsPath, "utf8")).resolves.toBe(bytesBefore);
    }
  });

  it("reads runName from the started payload with a legacy runId fallback", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-initialize-legacy-name-"));
    const created = await initializeRun({
      workflow,
      input: {},
      runName: "legacy-runname-run",
      cwd,
    });
    const eventsPath = join(created.runDir, "events.jsonl");
    const events = await readRunEvents(created.runDir);
    const rewriteStartedPayload = async (payload: Record<string, unknown>) => {
      const rewritten = events.map((event) =>
        event.type === "workflow.started" ? { ...event, payload } : event,
      );
      await writeFile(
        eventsPath,
        `${rewritten.map((event) => JSON.stringify(event)).join("\n")}\n`,
        "utf8",
      );
      return rewritten;
    };

    const missingName = await rewriteStartedPayload({ input: {} });
    let resumed = await initializeRun({ workflow, resume: { runDir: created.runDir } });
    expect(resumed.runId).toBe(created.runId);
    expect(resumed.runName).toBe(created.runId);
    expect(resumed.previousEvents).toEqual(missingName);

    await rewriteStartedPayload({ input: {}, runName: "" });
    resumed = await initializeRun({ workflow, resume: { runDir: created.runDir } });
    expect(resumed.runName).toBe(created.runId);

    const explicitName = await rewriteStartedPayload({ input: {}, runName: "requested-base-name" });
    resumed = await initializeRun({ workflow, resume: { runDir: created.runDir } });
    expect(resumed.runId).toBe(created.runId);
    expect(resumed.runName).toBe("requested-base-name");
    expect(resumed.previousEvents).toEqual(explicitName);
  });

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
