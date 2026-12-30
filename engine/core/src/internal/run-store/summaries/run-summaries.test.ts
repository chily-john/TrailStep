import { mkdir, mkdtemp, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";
import type { RunSummary, RunSummaryStatus } from "./run-summaries.js";
import { listRunSummaries, selectRecentFailedRunSummaries } from "./run-summaries.js";

describe("listRunSummaries", () => {
  it("summarizes persisted parallel track branches without mutating run artifacts", async ({
    task,
  }) => {
    const cwd = join(
      "node_modules",
      ".tmp-trailstep-run-summaries-tests",
      `${task.id}-parallel-track`,
    );
    const runDir = join(cwd, ".trailstep", "runs", "parallel-track-run");
    await mkdir(join(runDir, "branches"), { recursive: true });

    await writeFile(
      join(runDir, "track.json"),
      `${JSON.stringify(
        {
          runId: "parallel-track-run",
          status: "failed",
          workers: 2,
          failurePolicy: "fail-fast",
          rootBranchId: "root",
          splitOccurred: true,
          branches: ["branch-1", "branch-2"],
        },
        null,
        2,
      )}\n`,
      "utf8",
    );
    await writeFile(
      join(runDir, "branches", "branch-1.json"),
      `${JSON.stringify(
        {
          branchId: "branch-1",
          requestedBranchId: "requested-alpha",
          parentBranchId: "root",
          status: "done",
          workflowId: "child-workflow",
          source: "split root",
          output: { answer: 42 },
          message: "alpha finished",
          createdAt: "2026-08-01T00:00:00.000Z",
          updatedAt: "2026-08-01T00:00:03.000Z",
          latestStepIndex: 2,
          latestStepId: "alpha-step",
        },
        null,
        2,
      )}\n`,
      "utf8",
    );
    await writeFile(
      join(runDir, "branches", "branch-2.json"),
      `${JSON.stringify(
        {
          branchId: "branch-2",
          requestedBranchId: "requested-beta",
          parentBranchId: "root",
          status: "failed",
          workflowId: "child-workflow",
          source: "split root",
          output: {},
          failure: { message: "beta exploded" },
          wait: { reason: "needs human", prompt: "Pick a fix" },
          createdAt: "2026-08-01T00:00:00.000Z",
          updatedAt: "2026-08-01T00:00:04.000Z",
          latestStepIndex: 3,
          latestStepId: "beta-step",
        },
        null,
        2,
      )}\n`,
      "utf8",
    );
    await writeFile(
      join(runDir, "events.jsonl"),
      `${[
        eventLine({
          id: "event-1",
          runId: "parallel-track-run",
          workflowId: "parent-workflow",
          type: "workflow.started",
          timestamp: "2026-08-01T00:00:00.000Z",
        }),
        eventLine({
          id: "event-2",
          runId: "parallel-track-run",
          workflowId: "child-workflow",
          stepId: "alpha-step",
          type: "step.display",
          timestamp: "2026-08-01T00:00:03.000Z",
          payload: { branchId: "branch-1", message: "alpha display from event" },
        }),
        eventLine({
          id: "event-3",
          runId: "parallel-track-run",
          workflowId: "child-workflow",
          stepId: "beta-step",
          type: "step.failed",
          timestamp: "2026-08-01T00:00:04.000Z",
          payload: {
            branchId: "branch-2",
            failure: { code: "branch_failed", message: "beta exploded from event" },
          },
        }),
        eventLine({
          id: "event-4",
          runId: "parallel-track-run",
          workflowId: "parent-workflow",
          type: "branch.created",
          timestamp: "2026-08-01T00:00:01.000Z",
          payload: {
            branchId: "branch-1",
            branchKey: "0",
            requestedBranchId: "requested-alpha",
            parentBranchId: "root",
            workflowId: "child-workflow",
            source: "split root",
            failurePolicy: "fail-fast",
          },
        }),
        eventLine({
          id: "event-5",
          runId: "parallel-track-run",
          workflowId: "parent-workflow",
          type: "branch.statusChanged",
          timestamp: "2026-08-01T00:00:03.000Z",
          payload: {
            branchId: "branch-1",
            status: "done",
            latestStepIndex: 2,
            latestStepId: "alpha-step",
            message: "alpha finished",
            output: { answer: 42 },
          },
        }),
        eventLine({
          id: "event-6",
          runId: "parallel-track-run",
          workflowId: "parent-workflow",
          type: "branch.created",
          timestamp: "2026-08-01T00:00:02.000Z",
          payload: {
            branchId: "branch-2",
            branchKey: "1",
            requestedBranchId: "requested-beta",
            parentBranchId: "root",
            workflowId: "child-workflow",
            source: "split root",
            failurePolicy: "fail-fast",
          },
        }),
        eventLine({
          id: "event-7",
          runId: "parallel-track-run",
          workflowId: "parent-workflow",
          type: "branch.statusChanged",
          timestamp: "2026-08-01T00:00:04.000Z",
          payload: {
            branchId: "branch-2",
            status: "failed",
            latestStepIndex: 3,
            latestStepId: "beta-step",
            message: "beta exploded",
            failure: { code: "branch_failed", message: "beta exploded" },
            wait: {
              stepId: "approval",
              waitId: "w2",
              message: "needs human",
              artifactPaths: {
                requestFile: "steps/0003-approval/waits/w2/request.json",
                answerFile: "steps/0003-approval/waits/w2/answer.json",
              },
            },
          },
        }),
        eventLine({
          id: "event-8",
          runId: "parallel-track-run",
          workflowId: "parent-workflow",
          type: "workflow.failed",
          timestamp: "2026-08-01T00:00:05.000Z",
          payload: { failure: { code: "branch_failed", message: "beta exploded" } },
        }),
      ].join("\n")}\n`,
      "utf8",
    );

    await expect(listRunSummaries({ cwd })).resolves.toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          runId: "parallel-track-run",
          track: expect.objectContaining({
            runId: "parallel-track-run",
            status: "failed",
            branches: [
              expect.objectContaining({
                branchId: "branch-1",
                requestedBranchId: "requested-alpha",
                parentBranchId: "root",
                status: "done",
                workflowId: "child-workflow",
                latestStepIndex: 2,
                latestStepId: "alpha-step",
                latestMessage: "alpha finished",
                output: { answer: 42 },
              }),
              expect.objectContaining({
                branchId: "branch-2",
                requestedBranchId: "requested-beta",
                parentBranchId: "root",
                status: "failed",
                workflowId: "child-workflow",
                latestStepIndex: 3,
                latestStepId: "beta-step",
                latestMessage: "beta exploded",
                failure: expect.objectContaining({
                  code: "branch_failed",
                  message: "beta exploded",
                }),
              }),
            ],
          }),
        }),
      ]),
    );
  });

  it("does not classify a retried-successful run as a recent failed run", async ({ task }) => {
    const cwd = join("node_modules", ".tmp-trailstep-run-summaries-tests", task.id);
    const runDir = join(cwd, ".trailstep", "runs", "retried-successful-run");
    await mkdir(runDir, { recursive: true });

    await writeFile(
      join(runDir, "events.jsonl"),
      `${[
        eventLine({
          id: "event-1",
          type: "workflow.started",
          timestamp: "2026-07-31T00:00:00.000Z",
          payload: { input: {} },
        }),
        eventLine({
          id: "failed-event",
          type: "step.failed",
          stepId: "review",
          timestamp: "2026-07-31T00:00:01.000Z",
          payload: { failure: { message: "review failed" } },
        }),
        eventLine({
          id: "event-3",
          type: "workflow.retryStarted",
          timestamp: "2026-07-31T00:00:02.000Z",
          payload: { sourceFailureEventId: "failed-event" },
        }),
        eventLine({
          id: "event-4",
          type: "step.started",
          stepId: "review",
          timestamp: "2026-07-31T00:00:03.000Z",
        }),
        eventLine({
          id: "event-5",
          type: "step.completed",
          stepId: "review",
          timestamp: "2026-07-31T00:00:04.000Z",
        }),
        eventLine({
          id: "event-6",
          type: "workflow.completed",
          timestamp: "2026-07-31T00:00:05.000Z",
          payload: { output: {} },
        }),
      ].join("\n")}\n`,
      "utf8",
    );

    await expect(listRunSummaries({ cwd })).resolves.toEqual([
      expect.objectContaining({ runId: "retried-successful-run", status: "completed" }),
    ]);
  });

  it("ignores an event-less terminal track snapshot and has no event timestamp", async ({
    task,
  }) => {
    const cwd = join("node_modules", ".tmp-trailstep-run-summaries-tests", task.id);
    const runDir = join(cwd, ".trailstep", "runs", "eventless-terminal-run");
    const trackPath = join(runDir, "track.json");
    await mkdir(runDir, { recursive: true });
    await writeFile(
      trackPath,
      `${JSON.stringify({
        runId: "eventless-terminal-run",
        workflowId: "workflow-a",
        status: "completed",
        branches: [],
      })}\n`,
      "utf8",
    );
    const old = new Date("2026-01-01T00:00:00.000Z");
    await utimes(trackPath, old, old);

    const summaries = await listRunSummaries({ cwd });
    expect(summaries).toEqual([
      expect.objectContaining({
        runId: "eventless-terminal-run",
        status: "stale",
        stale: true,
      }),
    ]);
    expect(summaries[0]?.lastTimestamp).toBeUndefined();
  });

  it("reports an event-less run with a live run lock as active and ignores a track", async ({
    task,
  }) => {
    const cwd = join("node_modules", ".tmp-trailstep-run-summaries-tests", task.id);
    const runDir = join(cwd, ".trailstep", "runs", "fresh-track-run");
    await mkdir(runDir, { recursive: true });
    await writeFile(
      join(runDir, "track.json"),
      `${JSON.stringify({
        runId: "fresh-track-run",
        workflowId: "factory-maintenance",
        status: "running",
        ownerPid: process.pid,
        branches: [],
        splitOccurred: false,
      })}\n`,
      "utf8",
    );
    await writeLiveRunLock(runDir, "fresh-track-run");

    await expect(listRunSummaries({ cwd })).resolves.toEqual([
      expect.objectContaining({
        runId: "fresh-track-run",
        status: "active",
        track: expect.objectContaining({ status: "running", ownerPid: process.pid }),
      }),
    ]);
  });

  it("ignores an event-less dead-owner track snapshot and reports stale", async ({ task }) => {
    const cwd = join("node_modules", ".tmp-trailstep-run-summaries-tests", task.id);
    const runDir = join(cwd, ".trailstep", "runs", "dead-owner-run");
    await mkdir(runDir, { recursive: true });
    await writeFile(join(runDir, "events.jsonl"), "", "utf8");
    await writeFile(
      join(runDir, "track.json"),
      `${JSON.stringify({
        runId: "dead-owner-run",
        status: "running",
        ownerPid: 2_147_483_647,
        branches: [],
      })}\n`,
      "utf8",
    );

    const summaries = await listRunSummaries({ cwd });
    expect(summaries).toHaveLength(1);
    expect(summaries[0]).toEqual(
      expect.objectContaining({ runId: "dead-owner-run", status: "stale", stale: true }),
    );
  });

  it("reports an event-less legacy run without a track as stale", async ({ task }) => {
    const cwd = join("node_modules", ".tmp-trailstep-run-summaries-tests", task.id);
    await mkdir(join(cwd, ".trailstep", "runs", "legacy-eventless-run"), { recursive: true });

    await expect(listRunSummaries({ cwd })).resolves.toEqual([
      expect.objectContaining({ runId: "legacy-eventless-run", status: "stale", stale: true }),
    ]);
  });

  it("reports an event-less run with an unreadable track as stale", async ({ task }) => {
    const cwd = join("node_modules", ".tmp-trailstep-run-summaries-tests", task.id);
    const runDir = join(cwd, ".trailstep", "runs", "unreadable-track-run");
    await mkdir(runDir, { recursive: true });
    await writeFile(join(runDir, "track.json"), "[]\n", "utf8");

    await expect(listRunSummaries({ cwd })).resolves.toEqual([
      expect.objectContaining({ runId: "unreadable-track-run", status: "stale", stale: true }),
    ]);
  });

  it("never lists staging infrastructure as a run", async ({ task }) => {
    const cwd = join("node_modules", ".tmp-trailstep-run-summaries-tests", task.id);
    const runsRoot = join(cwd, ".trailstep", "runs");
    const staleTrack = `${JSON.stringify({
      runId: "phantom",
      status: "running",
      ownerPid: process.pid,
      branches: [],
    })}\n`;
    await mkdir(join(runsRoot, ".staging", "phantom"), { recursive: true });
    await writeFile(join(runsRoot, ".staging", "phantom", "track.json"), staleTrack, "utf8");

    await expect(listRunSummaries({ cwd })).resolves.toEqual([]);
  });

  it("keeps a contested foreign-track directory visible under its own name", async ({ task }) => {
    // A track-less creation can only rename onto an empty target, so a foreign
    // track-bearing directory at the final name is unreachable outside a
    // synthetic fixture. If it exists, it must stay visible: hiding it would
    // orphan a run some other creator believes it owns.
    const cwd = join("node_modules", ".tmp-trailstep-run-summaries-tests", task.id);
    const runsRoot = join(cwd, ".trailstep", "runs");
    const runDir = join(runsRoot, "contested-track-run");
    await mkdir(runDir, { recursive: true });
    await writeFile(
      join(runDir, "track.json"),
      `${JSON.stringify({
        runId: "someone-else",
        status: "running",
        ownerPid: process.pid,
        branches: [],
      })}\n`,
      "utf8",
    );

    const summaries = await listRunSummaries({ cwd });
    expect(summaries).toHaveLength(1);
    expect(summaries[0]).toMatchObject({
      runId: "contested-track-run",
      status: "stale",
      track: { runId: "contested-track-run" },
    });
  });
  it("reports a cancelled-then-resumed running run as active", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-run-summaries-cycle-"));
    const runId = "cancelled-then-resumed-run";
    const runDir = join(cwd, ".trailstep", "runs", runId);
    await mkdir(runDir, { recursive: true });
    await writeFile(
      join(runDir, "events.jsonl"),
      `${[
        eventLine({
          id: "event-1",
          runId,
          type: "workflow.started",
          timestamp: "2026-07-31T00:00:00.000Z",
        }),
        eventLine({
          id: "event-2",
          runId,
          type: "workflow.cancelRequested",
          timestamp: "2026-07-31T00:00:01.000Z",
        }),
        eventLine({
          id: "event-3",
          runId,
          type: "workflow.cancelled",
          timestamp: "2026-07-31T00:00:02.000Z",
        }),
        eventLine({
          id: "event-4",
          runId,
          type: "workflow.resumed",
          timestamp: "2026-07-31T00:00:03.000Z",
        }),
        eventLine({
          id: "event-5",
          runId,
          type: "step.started",
          stepId: "work",
          timestamp: "2026-07-31T00:00:04.000Z",
        }),
      ].join("\n")}\n`,
      "utf8",
    );
    await writeFile(
      join(runDir, "track.json"),
      `${JSON.stringify({ runId, status: "running", ownerPid: process.pid, branches: [] })}\n`,
      "utf8",
    );
    await writeLiveRunLock(runDir, runId);

    await expect(listRunSummaries({ cwd })).resolves.toEqual([
      expect.objectContaining({
        runId,
        status: "active",
        lastTimestamp: "2026-07-31T00:00:04.000Z",
      }),
    ]);
  });

  it("reports a failed-then-retried running run as active", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-run-summaries-cycle-"));
    const runId = "failed-then-retried-running-run";
    const runDir = join(cwd, ".trailstep", "runs", runId);
    await mkdir(runDir, { recursive: true });
    await writeFile(
      join(runDir, "events.jsonl"),
      `${[
        eventLine({
          id: "event-1",
          runId,
          type: "workflow.started",
          timestamp: "2026-07-31T00:00:00.000Z",
        }),
        eventLine({
          id: "failed-event",
          runId,
          type: "step.failed",
          stepId: "review",
          timestamp: "2026-07-31T00:00:01.000Z",
          payload: { failure: { message: "review failed" } },
        }),
        eventLine({
          id: "workflow-failed",
          runId,
          type: "workflow.failed",
          timestamp: "2026-07-31T00:00:02.000Z",
          payload: { failure: { message: "review failed" } },
        }),
        eventLine({
          id: "retry-event",
          runId,
          type: "workflow.retryStarted",
          timestamp: "2026-07-31T00:00:03.000Z",
          payload: {
            sourceFailureEventId: "failed-event",
            sourceFailureReplayPosition: 1,
          },
        }),
        eventLine({
          id: "event-5",
          runId,
          type: "step.started",
          stepId: "review",
          timestamp: "2026-07-31T00:00:04.000Z",
        }),
      ].join("\n")}\n`,
      "utf8",
    );
    await writeFile(
      join(runDir, "track.json"),
      `${JSON.stringify({ runId, status: "running", ownerPid: process.pid, branches: [] })}\n`,
      "utf8",
    );
    await writeLiveRunLock(runDir, runId);

    await expect(listRunSummaries({ cwd })).resolves.toEqual([
      expect.objectContaining({
        runId,
        status: "active",
        lastTimestamp: "2026-07-31T00:00:04.000Z",
      }),
    ]);
  });

  it("reports a run resumed and then cancelled again as cancelled", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-run-summaries-cycle-"));
    const runId = "resumed-then-cancelled-run";
    const runDir = join(cwd, ".trailstep", "runs", runId);
    await mkdir(runDir, { recursive: true });
    await writeFile(
      join(runDir, "events.jsonl"),
      `${[
        eventLine({
          id: "event-1",
          runId,
          type: "workflow.started",
          timestamp: "2026-07-31T00:00:00.000Z",
        }),
        eventLine({
          id: "event-2",
          runId,
          type: "workflow.cancelled",
          timestamp: "2026-07-31T00:00:01.000Z",
        }),
        eventLine({
          id: "event-3",
          runId,
          type: "workflow.resumed",
          timestamp: "2026-07-31T00:00:02.000Z",
        }),
        eventLine({
          id: "event-4",
          runId,
          type: "step.started",
          stepId: "work",
          timestamp: "2026-07-31T00:00:03.000Z",
        }),
        eventLine({
          id: "event-5",
          runId,
          type: "workflow.cancelRequested",
          timestamp: "2026-07-31T00:00:04.000Z",
        }),
        eventLine({
          id: "event-6",
          runId,
          type: "workflow.cancelled",
          timestamp: "2026-07-31T00:00:05.000Z",
        }),
      ].join("\n")}\n`,
      "utf8",
    );

    await expect(listRunSummaries({ cwd })).resolves.toEqual([
      expect.objectContaining({ runId, status: "cancelled" }),
    ]);
  });

  it("reports a resumed run whose earlier cycle was waiting as active", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-run-summaries-cycle-"));
    const runId = "resumed-from-wait-run";
    const runDir = join(cwd, ".trailstep", "runs", runId);
    await mkdir(runDir, { recursive: true });
    await writeFile(
      join(runDir, "events.jsonl"),
      `${[
        eventLine({
          id: "event-1",
          runId,
          type: "workflow.started",
          timestamp: "2026-07-31T00:00:00.000Z",
        }),
        eventLine({
          id: "wait-event",
          runId,
          type: "wait.started",
          stepId: "approval",
          timestamp: "2026-07-31T00:00:01.000Z",
          payload: { waitId: "approve", branchId: "root" },
        }),
        eventLine({
          id: "event-3",
          runId,
          type: "workflow.resumed",
          timestamp: "2026-07-31T00:00:02.000Z",
        }),
        eventLine({
          id: "event-4",
          runId,
          type: "step.started",
          stepId: "work",
          timestamp: "2026-07-31T00:00:03.000Z",
        }),
      ].join("\n")}\n`,
      "utf8",
    );
    await writeFile(
      join(runDir, "track.json"),
      `${JSON.stringify({ runId, status: "running", ownerPid: process.pid, branches: [] })}\n`,
      "utf8",
    );
    await writeLiveRunLock(runDir, runId);

    await expect(listRunSummaries({ cwd })).resolves.toEqual([
      expect.objectContaining({ runId, status: "active" }),
    ]);
  });

  it("reports a dangling step.started with no live lock as stale", async () => {
    const runId = "dangling-step-started-run";
    const { cwd, runDir } = await createRunDir("trailstep-run-summaries-dangling-", runId);
    await writeEventsFile(runDir, [
      eventLine({
        id: "event-1",
        runId,
        workflowId: "summary-projection-workflow",
        type: "workflow.started",
        timestamp: "2026-07-31T00:00:00.000Z",
      }),
      eventLine({
        id: "event-2",
        runId,
        workflowId: "summary-projection-workflow",
        type: "step.started",
        stepId: "work",
        timestamp: "2026-07-31T00:00:01.000Z",
      }),
    ]);

    await expect(listRunSummaries({ cwd })).resolves.toEqual([
      expect.objectContaining({ runId, status: "stale", stale: true }),
    ]);
  });

  it("reports a dangling step.started with a dead running track as stale", async () => {
    const runId = "dangling-step-started-dead-owner-run";
    const { cwd, runDir } = await createRunDir("trailstep-run-summaries-dangling-dead-", runId);
    await writeEventsFile(runDir, [
      eventLine({
        id: "event-1",
        runId,
        workflowId: "summary-projection-workflow",
        type: "workflow.started",
        timestamp: "2026-07-31T00:00:00.000Z",
      }),
      eventLine({
        id: "event-2",
        runId,
        workflowId: "summary-projection-workflow",
        type: "step.started",
        stepId: "work",
        timestamp: "2026-07-31T00:00:01.000Z",
      }),
    ]);
    await writeTrackFile(runDir, runId, { status: "running", ownerPid: DEAD_OWNER_PID });

    const summaries = await listRunSummaries({ cwd });
    expect(summaries).toHaveLength(1);
    expect(summaries[0]).toEqual(expect.objectContaining({ runId, status: "stale", stale: true }));
    expect(summaries[0]?.warning).toContain("No live process holds the run lock");
  });

  it("uses the classifier stale reason and does not read unreadable branch artifacts", async () => {
    const runId = "unreadable-track-summary-stale-run";
    const { cwd, runDir } = await createRunDir("trailstep-run-summaries-stale-fallback-", runId);
    await writeEventsFile(runDir, [
      eventLine({
        id: "event-1",
        runId,
        workflowId: "summary-projection-workflow",
        type: "workflow.started",
        timestamp: "2026-07-31T00:00:00.000Z",
      }),
      eventLine({
        id: "event-2",
        runId,
        workflowId: "summary-projection-workflow",
        type: "step.started",
        stepId: "work",
        timestamp: "2026-07-31T00:00:01.000Z",
      }),
    ]);
    await writeTrackFile(runDir, runId, {
      status: "running",
      ownerPid: DEAD_OWNER_PID,
      branches: ["branch-1"],
    });
    await mkdir(join(runDir, "branches"), { recursive: true });
    await writeFile(join(runDir, "branches", "branch-1.json"), "{not json\n", "utf8");

    const summaries = await listRunSummaries({ cwd });
    expect(summaries).toHaveLength(1);
    expect(summaries[0]).toEqual(expect.objectContaining({ runId, status: "stale", stale: true }));
    expect(summaries[0]?.trackWarning).toBeUndefined();
    expect(summaries[0]?.warning).toContain("No live process holds the run lock");
  });

  it("keeps a step.failed run parked on a wait active with the failure as detail", async () => {
    const runId = "step-failed-parked-wait-run";
    const { cwd, runDir } = await createRunDir("trailstep-run-summaries-failed-wait-", runId);
    await writeEventsFile(runDir, [
      eventLine({
        id: "event-1",
        runId,
        workflowId: "summary-projection-workflow",
        type: "workflow.started",
        timestamp: "2026-07-31T00:00:00.000Z",
      }),
      eventLine({
        id: "event-2",
        runId,
        workflowId: "summary-projection-workflow",
        type: "step.failed",
        stepId: "review",
        timestamp: "2026-07-31T00:00:01.000Z",
        payload: { failure: { message: "review failed" } },
      }),
      eventLine({
        id: "event-3",
        runId,
        workflowId: "summary-projection-workflow",
        type: "wait.started",
        stepId: "approval",
        timestamp: "2026-07-31T00:00:02.000Z",
        payload: { waitId: "approve" },
      }),
    ]);
    await writeTrackFile(runDir, runId, { status: "waiting", ownerPid: process.pid });

    const summaries = await listRunSummaries({ cwd });
    expect(summaries).toHaveLength(1);
    expect(summaries[0]).toEqual(
      expect.objectContaining({
        runId,
        status: "active",
        latestFailure: expect.objectContaining({
          event: expect.objectContaining({ type: "step.failed" }),
        }),
      }),
    );
    expect(summaries[0]?.status).not.toBe("failed");
  });

  it("reports a step.failed run with a dead running track as stale", async () => {
    const runId = "step-failed-dead-owner-run";
    const { cwd, runDir } = await createRunDir("trailstep-run-summaries-failed-dead-", runId);
    await writeEventsFile(runDir, [
      eventLine({
        id: "event-1",
        runId,
        workflowId: "summary-projection-workflow",
        type: "workflow.started",
        timestamp: "2026-07-31T00:00:00.000Z",
      }),
      eventLine({
        id: "event-2",
        runId,
        workflowId: "summary-projection-workflow",
        type: "step.failed",
        stepId: "review",
        timestamp: "2026-07-31T00:00:01.000Z",
        payload: { failure: { message: "review failed" } },
      }),
    ]);
    await writeTrackFile(runDir, runId, { status: "running", ownerPid: DEAD_OWNER_PID });

    await expect(listRunSummaries({ cwd })).resolves.toEqual([
      expect.objectContaining({
        runId,
        status: "stale",
        stale: true,
        latestFailure: expect.objectContaining({
          event: expect.objectContaining({ type: "step.failed" }),
        }),
      }),
    ]);
  });

  it("reports a step.failed run held by a live lock as active", async () => {
    const runId = "step-failed-live-lock-run";
    const { cwd, runDir } = await createRunDir("trailstep-run-summaries-failed-lock-", runId);
    await writeEventsFile(runDir, [
      eventLine({
        id: "event-1",
        runId,
        workflowId: "summary-projection-workflow",
        type: "workflow.started",
        timestamp: "2026-07-31T00:00:00.000Z",
      }),
      eventLine({
        id: "event-2",
        runId,
        workflowId: "summary-projection-workflow",
        type: "step.failed",
        stepId: "review",
        timestamp: "2026-07-31T00:00:01.000Z",
        payload: { failure: { message: "review failed" } },
      }),
    ]);
    await writeTrackFile(runDir, runId, { status: "running", ownerPid: process.pid });
    await writeLiveRunLock(runDir, runId);

    await expect(listRunSummaries({ cwd })).resolves.toEqual([
      expect.objectContaining({
        runId,
        status: "active",
        latestFailure: expect.objectContaining({
          event: expect.objectContaining({ type: "step.failed" }),
        }),
      }),
    ]);
  });

  it("reports a terminal workflow.failed run as failed with its failure", async () => {
    const runId = "workflow-failed-terminal-run";
    const { cwd, runDir } = await createRunDir("trailstep-run-summaries-workflow-failed-", runId);
    await writeEventsFile(runDir, [
      eventLine({
        id: "event-1",
        runId,
        workflowId: "summary-projection-workflow",
        type: "workflow.started",
        timestamp: "2026-07-31T00:00:00.000Z",
      }),
      eventLine({
        id: "event-2",
        runId,
        workflowId: "summary-projection-workflow",
        type: "step.failed",
        stepId: "review",
        timestamp: "2026-07-31T00:00:01.000Z",
        payload: { failure: { message: "review failed" } },
      }),
      eventLine({
        id: "event-3",
        runId,
        workflowId: "summary-projection-workflow",
        type: "workflow.failed",
        timestamp: "2026-07-31T00:00:02.000Z",
        payload: { failure: { message: "review failed" } },
      }),
    ]);

    await expect(listRunSummaries({ cwd })).resolves.toEqual([
      expect.objectContaining({
        runId,
        status: "failed",
        latestFailure: expect.objectContaining({
          workflowId: "summary-projection-workflow",
        }),
      }),
    ]);
  });

  it("ignores an event-less terminal track even with a live lock", async () => {
    const runId = "eventless-completed-live-lock-run";
    const { cwd, runDir } = await createRunDir("trailstep-run-summaries-eventless-lock-", runId);
    await writeTrackFile(runDir, runId, {
      status: "completed",
      workflowId: "summary-projection-workflow",
    });
    await writeLiveRunLock(runDir, runId);

    await expect(listRunSummaries({ cwd })).resolves.toEqual([
      expect.objectContaining({ runId, status: "active" }),
    ]);
  });

  it("reports an event-less run with a live lock and no track as active", async () => {
    const runId = "eventless-live-lock-no-track-run";
    const { cwd, runDir } = await createRunDir("trailstep-run-summaries-eventless-live-", runId);
    await writeLiveRunLock(runDir, runId);

    await expect(listRunSummaries({ cwd })).resolves.toEqual([
      expect.objectContaining({ runId, status: "active" }),
    ]);
  });

  it("reports a bare cancelRequested with no live lock as stale", async () => {
    const runId = "bare-cancel-no-track-run";
    const { cwd, runDir } = await createRunDir("trailstep-run-summaries-cancel-missing-", runId);
    await writeEventsFile(runDir, [
      eventLine({
        id: "event-1",
        runId,
        workflowId: "summary-projection-workflow",
        type: "workflow.started",
        timestamp: "2026-07-31T00:00:00.000Z",
      }),
      eventLine({
        id: "event-2",
        runId,
        workflowId: "summary-projection-workflow",
        type: "workflow.cancelRequested",
        timestamp: "2026-07-31T00:00:01.000Z",
      }),
    ]);

    await expect(listRunSummaries({ cwd })).resolves.toEqual([
      expect.objectContaining({ runId, status: "stale", stale: true }),
    ]);
  });

  it("reports a bare cancelRequested with a live lock as active", async () => {
    const runId = "bare-cancel-live-lock-run";
    const { cwd, runDir } = await createRunDir("trailstep-run-summaries-cancel-live-", runId);
    await writeEventsFile(runDir, [
      eventLine({
        id: "event-1",
        runId,
        workflowId: "summary-projection-workflow",
        type: "workflow.started",
        timestamp: "2026-07-31T00:00:00.000Z",
      }),
      eventLine({
        id: "event-2",
        runId,
        workflowId: "summary-projection-workflow",
        type: "workflow.cancelRequested",
        timestamp: "2026-07-31T00:00:01.000Z",
      }),
    ]);
    await writeLiveRunLock(runDir, runId);

    await expect(listRunSummaries({ cwd })).resolves.toEqual([
      expect.objectContaining({ runId, status: "active" }),
    ]);
  });

  it("reports a bare cancelRequested with a dead running track as stale", async () => {
    const runId = "bare-cancel-dead-owner-run";
    const { cwd, runDir } = await createRunDir("trailstep-run-summaries-cancel-dead-", runId);
    await writeEventsFile(runDir, [
      eventLine({
        id: "event-1",
        runId,
        workflowId: "summary-projection-workflow",
        type: "workflow.started",
        timestamp: "2026-07-31T00:00:00.000Z",
      }),
      eventLine({
        id: "event-2",
        runId,
        workflowId: "summary-projection-workflow",
        type: "workflow.cancelRequested",
        timestamp: "2026-07-31T00:00:01.000Z",
      }),
    ]);
    await writeTrackFile(runDir, runId, { status: "running", ownerPid: DEAD_OWNER_PID });

    const summaries = await listRunSummaries({ cwd });
    expect(summaries).toHaveLength(1);
    expect(summaries[0]).toEqual(expect.objectContaining({ runId, status: "stale", stale: true }));
  });

  it("folds a post-P1b branch trail without reading a stray track snapshot", async () => {
    const { cwd, runDir } = await createRunDir(
      "trailstep-run-summaries-fold-",
      "folded-branch-run",
    );
    const runId = "folded-branch-run";
    await writeEventsFile(runDir, [
      eventLine({
        id: "event-1",
        runId,
        workflowId: "folded-workflow",
        type: "workflow.started",
        timestamp: "2026-08-01T00:00:00.000Z",
      }),
      eventLine({
        id: "event-2",
        runId,
        workflowId: "folded-workflow",
        type: "branch.created",
        timestamp: "2026-08-01T00:00:01.000Z",
        payload: {
          branchId: "root",
          workflowId: "folded-workflow",
          source: "start",
          failurePolicy: "all-settled",
        },
      }),
      eventLine({
        id: "event-3",
        runId,
        workflowId: "folded-workflow",
        type: "branch.statusChanged",
        timestamp: "2026-08-01T00:00:02.000Z",
        payload: {
          branchId: "root",
          status: "done",
          latestStepIndex: 1,
          latestStepId: "work",
          output: { answer: 42 },
        },
      }),
      eventLine({
        id: "event-4",
        runId,
        workflowId: "folded-workflow",
        type: "workflow.completed",
        timestamp: "2026-08-01T00:00:03.000Z",
        payload: { output: { answer: 42 } },
      }),
    ]);
    // A stray legacy snapshot must be ignored once the trail carries branch events.
    await writeTrackFile(runDir, runId, {
      status: "failed",
      ownerPid: DEAD_OWNER_PID,
      branches: ["ghost"],
    });

    const summaries = await listRunSummaries({ cwd });

    expect(summaries).toEqual([
      expect.objectContaining({
        runId,
        status: "completed",
        track: expect.objectContaining({
          status: "completed",
          failurePolicy: "all-settled",
          rootBranchId: "root",
          splitOccurred: false,
          branches: [
            expect.objectContaining({
              branchId: "root",
              status: "done",
              latestStepIndex: 1,
              latestStepId: "work",
              output: { answer: 42 },
            }),
          ],
        }),
      }),
    ]);
    expect(summaries[0]?.trackWarning).toBeUndefined();
  });

  it("projects cancelled branches for queued, running, and waiting branches after workflow.cancelled (HS1-6)", async () => {
    const runId = "cancelled-branches-summary-run";
    const { cwd, runDir } = await createRunDir("trailstep-run-summaries-cancel-branches-", runId);
    const wait = {
      stepId: "approval",
      waitId: "approve",
      message: "Approve?",
      artifactPaths: {
        requestFile: "steps/0002-approval/waits/approve/request.json",
        answerFile: "steps/0002-approval/waits/approve/answer.json",
      },
    };
    await writeEventsFile(runDir, [
      eventLine({
        id: "started",
        runId,
        workflowId: "cancel-summary-workflow",
        type: "workflow.started",
        timestamp: "2026-08-01T00:00:00.000Z",
      }),
      eventLine({
        id: "created-queued",
        runId,
        workflowId: "cancel-summary-workflow",
        type: "branch.created",
        timestamp: "2026-08-01T00:00:01.000Z",
        payload: { branchId: "queued-branch", source: "start", failurePolicy: "fail-fast" },
      }),
      eventLine({
        id: "created-running",
        runId,
        workflowId: "cancel-summary-workflow",
        type: "branch.created",
        timestamp: "2026-08-01T00:00:01.000Z",
        payload: { branchId: "running-branch", source: "start", failurePolicy: "fail-fast" },
      }),
      eventLine({
        id: "running",
        runId,
        workflowId: "cancel-summary-workflow",
        type: "branch.statusChanged",
        timestamp: "2026-08-01T00:00:02.000Z",
        payload: { branchId: "running-branch", status: "running", latestStepIndex: 0 },
      }),
      eventLine({
        id: "created-waiting",
        runId,
        workflowId: "cancel-summary-workflow",
        type: "branch.created",
        timestamp: "2026-08-01T00:00:01.000Z",
        payload: { branchId: "waiting-branch", source: "start", failurePolicy: "fail-fast" },
      }),
      eventLine({
        id: "waiting",
        runId,
        workflowId: "cancel-summary-workflow",
        type: "branch.statusChanged",
        timestamp: "2026-08-01T00:00:03.000Z",
        payload: {
          branchId: "waiting-branch",
          status: "waiting",
          latestStepIndex: 2,
          wait,
        },
      }),
      eventLine({
        id: "cancel-requested",
        runId,
        workflowId: "cancel-summary-workflow",
        type: "workflow.cancelRequested",
        timestamp: "2026-08-01T00:00:04.000Z",
      }),
      eventLine({
        id: "cancelled",
        runId,
        workflowId: "cancel-summary-workflow",
        type: "workflow.cancelled",
        timestamp: "2026-08-01T00:00:05.000Z",
      }),
    ]);

    const summaries = await listRunSummaries({ cwd });
    expect(summaries).toHaveLength(1);
    expect(summaries[0]).toMatchObject({
      runId,
      status: "cancelled",
      track: expect.objectContaining({
        status: "cancelled",
        branches: expect.arrayContaining([
          expect.objectContaining({ branchId: "queued-branch", status: "cancelled" }),
          expect.objectContaining({ branchId: "running-branch", status: "cancelled" }),
          expect.objectContaining({ branchId: "waiting-branch", status: "cancelled" }),
        ]),
      }),
    });
    const waitingBranch = summaries[0]?.track?.branches.find(
      (branch) => branch.branchId === "waiting-branch",
    );
    expect(waitingBranch?.wait).toBeUndefined();
  });

  it("keeps a pre-reopen waiting sibling branch and wait across the crash/reopen window (HS3-2)", async () => {
    const runId = "reopen-crash-window-run";
    const { cwd, runDir } = await createRunDir("trailstep-run-summaries-reopen-crash-", runId);
    const wait = {
      stepId: "approval",
      waitId: "approval",
      message: "Approve sibling?",
      artifactPaths: {
        requestFile: "steps/0002-approval/waits/approval/request.json",
        answerFile: "steps/0002-approval/waits/approval/answer.json",
      },
    };
    await writeEventsFile(runDir, [
      eventLine({
        id: "started",
        runId,
        workflowId: "reopen-crash-workflow",
        type: "workflow.started",
        timestamp: "2026-08-01T00:00:00.000Z",
      }),
      eventLine({
        id: "pending-created",
        runId,
        workflowId: "reopen-crash-workflow",
        type: "branch.created",
        timestamp: "2026-08-01T00:00:01.000Z",
        payload: {
          branchId: "pending-branch",
          parentBranchId: "root",
          source: "split root",
          failurePolicy: "fail-fast",
        },
      }),
      eventLine({
        id: "pending-wait-started",
        runId,
        workflowId: "reopen-crash-workflow",
        stepId: "approval",
        type: "wait.started",
        timestamp: "2026-08-01T00:00:02.000Z",
        payload: {
          branchId: "pending-branch",
          waitId: "approval",
          message: "Approve sibling?",
          artifactPaths: wait.artifactPaths,
        },
      }),
      eventLine({
        id: "pending-waiting",
        runId,
        workflowId: "reopen-crash-workflow",
        type: "branch.statusChanged",
        timestamp: "2026-08-01T00:00:03.000Z",
        payload: {
          branchId: "pending-branch",
          status: "waiting",
          latestStepIndex: 2,
          wait,
        },
      }),
      eventLine({
        id: "reopened",
        runId,
        workflowId: "reopen-crash-workflow",
        type: "workflow.resumed",
        timestamp: "2026-08-01T00:00:04.000Z",
      }),
    ]);

    const summaries = await listRunSummaries({ cwd });
    expect(summaries).toHaveLength(1);
    expect(summaries[0]).toMatchObject({
      runId,
      status: "active",
      lastTimestamp: "2026-08-01T00:00:04.000Z",
      track: expect.objectContaining({
        status: "waiting",
        branches: [
          expect.objectContaining({
            branchId: "pending-branch",
            status: "waiting",
            wait: expect.objectContaining({ waitId: "approval" }),
          }),
        ],
      }),
    });
    expect(summaries[0]?.stale).toBeUndefined();
    expect(summaries[0]?.trackWarning).toBeUndefined();
  });

  it("selects recent failed runs by recorded failure rather than status", () => {
    const now = new Date("2026-08-01T00:00:00.000Z");
    const summaries: readonly RunSummary[] = [
      failureSummary("stale-failure-run", "stale", {
        lastTimestamp: "2026-07-31T00:00:01.000Z",
        failureTimestamp: "2026-07-31T00:00:01.000Z",
      }),
      failureSummary("active-failure-run", "active", {
        lastTimestamp: "2026-07-31T00:00:02.000Z",
        failureTimestamp: "2026-07-31T00:00:02.000Z",
      }),
      failureSummary("old-failure-run", "failed", {
        lastTimestamp: "2020-01-01T00:00:00.000Z",
        failureTimestamp: "2020-01-01T00:00:00.000Z",
      }),
      {
        runId: "failed-without-failure-run",
        runDir: "/tmp/failed-without-failure-run",
        status: "failed",
        lastTimestamp: "2026-07-31T00:00:00.000Z",
      },
    ];

    expect(
      selectRecentFailedRunSummaries(summaries, { now }).map((summary) => summary.runId),
    ).toEqual(["active-failure-run", "stale-failure-run"]);
  });
});

const DEAD_OWNER_PID = 2_147_483_647;

function largeOrchestratorTrail(
  runId: string,
  options: { readonly terminalWorkflowId?: string } = {},
): string {
  const lines: string[] = [
    eventLine({
      id: "event-started",
      runId,
      workflowId: "orchestrator",
      type: "workflow.started",
      timestamp: "2026-08-01T00:00:00.000Z",
      payload: { input: {} },
    }),
    eventLine({
      id: "event-root-branch",
      runId,
      workflowId: "orchestrator",
      type: "branch.created",
      timestamp: "2026-08-01T00:00:01.000Z",
      payload: {
        branchId: "root",
        branchKey: "0",
        workflowId: "orchestrator",
        source: "start",
        failurePolicy: "fail-fast",
      },
    }),
  ];
  for (let index = 0; index < 120; index += 1) {
    lines.push(
      eventLine({
        id: `event-pad-${index}`,
        runId,
        workflowId: "child-workflow",
        type: "step.started",
        stepId: "pad-step",
        timestamp: "2026-08-01T00:00:02.000Z",
        payload: { branchId: "child-branch", padding: "x".repeat(900) },
      }),
    );
  }
  lines.push(
    eventLine({
      id: "event-child-branch",
      runId,
      workflowId: "orchestrator",
      type: "branch.created",
      timestamp: "2026-08-01T00:00:03.000Z",
      payload: {
        branchId: "child-branch",
        parentBranchId: "root",
        workflowId: "child-workflow",
        source: "split root",
        failurePolicy: "fail-fast",
      },
    }),
  );
  if (options.terminalWorkflowId !== undefined) {
    lines.push(
      eventLine({
        id: "event-completed",
        runId,
        workflowId: options.terminalWorkflowId,
        type: "workflow.completed",
        timestamp: "2026-08-01T00:00:04.000Z",
        payload: { output: {} },
      }),
    );
  }
  return `${lines.join("\n")}\n`;
}

async function createRunDir(
  prefix: string,
  runId: string,
): Promise<{ readonly cwd: string; readonly runDir: string }> {
  const cwd = await mkdtemp(join(tmpdir(), prefix));
  const runDir = join(cwd, ".trailstep", "runs", runId);
  await mkdir(runDir, { recursive: true });
  return { cwd, runDir };
}

async function writeEventsFile(runDir: string, lines: readonly string[]): Promise<void> {
  await writeFile(join(runDir, "events.jsonl"), `${lines.join("\n")}\n`, "utf8");
}

async function writeTrackFile(
  runDir: string,
  runId: string,
  track: Record<string, unknown>,
): Promise<void> {
  await writeFile(
    join(runDir, "track.json"),
    `${JSON.stringify({ runId, branches: [], ...track })}\n`,
    "utf8",
  );
}

async function writeLiveRunLock(runDir: string, runId: string): Promise<void> {
  await writeFile(
    join(runDir, "run.lock"),
    `${JSON.stringify({
      schemaVersion: 1,
      runId,
      pid: process.pid,
      startedAt: "2026-07-31T00:00:00.000Z",
      lastHeartbeatAt: "2026-07-31T00:00:00.000Z",
      nonce: "summary-test-nonce",
    })}\n`,
    "utf8",
  );
}

function failureSummary(
  runId: string,
  status: RunSummaryStatus,
  options: { readonly lastTimestamp: string; readonly failureTimestamp: string },
): RunSummary {
  return {
    runId,
    runDir: `/tmp/${runId}`,
    status,
    lastTimestamp: options.lastTimestamp,
    latestFailure: {
      event: {
        id: `failure-${runId}`,
        runId,
        workflowId: "recent-failure-workflow",
        type: "step.failed",
        timestamp: options.failureTimestamp,
        schemaVersion: "v0",
        payload: { failure: { message: "boom" } },
      },
      replayPosition: 1,
      workflowId: "recent-failure-workflow",
    },
  };
}

function eventLine(options: {
  readonly id: string;
  readonly type: string;
  readonly timestamp: string;
  readonly runId?: string;
  readonly workflowId?: string;
  readonly stepId?: string;
  readonly payload?: Record<string, unknown>;
}): string {
  return JSON.stringify({
    id: options.id,
    runId: options.runId ?? "retried-successful-run",
    workflowId: options.workflowId ?? "retry-aware-workflow",
    stepId: options.stepId,
    type: options.type,
    timestamp: options.timestamp,
    schemaVersion: "v0",
    payload: options.payload ?? {},
  });
}

describe("truncated summary tail warning", () => {
  it("surfaces a warning when a >64KiB single-cycle trail is truncated by the tail bound", async ({
    task,
  }) => {
    const cwd = join("node_modules", ".tmp-trailstep-run-summaries-tests", task.id);
    const runId = "truncated-single-cycle-run";
    const runDir = join(cwd, ".trailstep", "runs", runId);
    await mkdir(runDir, { recursive: true });
    const lines: string[] = [];
    lines.push(
      eventLine({
        id: "event-started",
        runId,
        workflowId: "truncated-workflow",
        type: "workflow.started",
        timestamp: "2026-08-01T00:00:00.000Z",
        payload: { input: {} },
      }),
    );
    lines.push(
      eventLine({
        id: "event-branch-created",
        runId,
        workflowId: "truncated-workflow",
        type: "branch.created",
        timestamp: "2026-08-01T00:00:01.000Z",
        payload: {
          branchId: "root",
          branchKey: "0",
          workflowId: "truncated-workflow",
          source: "start",
          failurePolicy: "fail-fast",
        },
      }),
    );
    lines.push(
      eventLine({
        id: "event-branch-running",
        runId,
        workflowId: "truncated-workflow",
        type: "branch.statusChanged",
        timestamp: "2026-08-01T00:00:02.000Z",
        payload: { branchId: "root", status: "running", latestStepIndex: 0 },
      }),
    );
    for (let index = 0; index < 120; index += 1) {
      lines.push(
        eventLine({
          id: `event-step-${index}`,
          runId,
          workflowId: "truncated-workflow",
          type: "step.started",
          stepId: "pad-step",
          timestamp: "2026-08-01T00:00:03.000Z",
          payload: { padding: "x".repeat(900) },
        }),
      );
    }
    lines.push(
      eventLine({
        id: "event-completed",
        runId,
        workflowId: "truncated-workflow",
        type: "workflow.completed",
        timestamp: "2026-08-01T00:00:04.000Z",
        payload: { output: {} },
      }),
    );
    const contents = `${lines.join("\n")}\n`;
    expect(Buffer.byteLength(contents, "utf8")).toBeGreaterThan(64 * 1024);
    await writeFile(join(runDir, "events.jsonl"), contents, "utf8");

    const summaries = await listRunSummaries({ cwd });
    expect(summaries).toHaveLength(1);
    expect(summaries[0]).toMatchObject({
      runId,
      status: "completed",
      trackWarning: expect.stringContaining("65536"),
    });
    expect(summaries[0]?.trackWarning).toContain("tail bound");
  });
});

describe("large trail classification and root workflow identity", () => {
  it("classifies a >64KiB live-locked trail as active with root workflow id from the head", async () => {
    const runId = "large-live-orchestrator-run";
    const { cwd, runDir } = await createRunDir("trailstep-run-summaries-large-live-", runId);
    await writeEventsFile(runDir, largeOrchestratorTrail(runId).trimEnd().split("\n"));
    await writeLiveRunLock(runDir, runId);

    const summaries = await listRunSummaries({ cwd });
    expect(summaries).toHaveLength(1);
    expect(summaries[0]).toMatchObject({
      runId,
      status: "active",
      workflowId: "orchestrator",
      trackWarning: expect.stringContaining("65536"),
      track: expect.objectContaining({
        workflowId: "orchestrator",
        branches: expect.arrayContaining([
          expect.objectContaining({ branchId: "child-branch", workflowId: "child-workflow" }),
        ]),
      }),
    });
    expect(summaries[0]?.trackWarning).toContain("tail bound");
  });

  it("keeps a >64KiB incomplete trail without a live lock unknown", async () => {
    const runId = "large-dead-orchestrator-run";
    const { cwd, runDir } = await createRunDir("trailstep-run-summaries-large-dead-", runId);
    await writeEventsFile(runDir, largeOrchestratorTrail(runId).trimEnd().split("\n"));
    await writeFile(
      join(runDir, "run.lock"),
      `${JSON.stringify({
        schemaVersion: 1,
        runId,
        pid: DEAD_OWNER_PID,
        startedAt: "2026-07-31T00:00:00.000Z",
        lastHeartbeatAt: "2026-07-31T00:00:00.000Z",
        nonce: "dead-large-trail-nonce",
      })}\n`,
      "utf8",
    );

    const summaries = await listRunSummaries({ cwd });
    expect(summaries).toHaveLength(1);
    expect(summaries[0]).toMatchObject({
      runId,
      status: "unknown",
      workflowId: "orchestrator",
      trackWarning: expect.stringContaining("65536"),
    });
  });

  it("classifies a >64KiB completed trail with the root workflow id from the head", async () => {
    const runId = "large-completed-orchestrator-run";
    const { cwd, runDir } = await createRunDir("trailstep-run-summaries-large-done-", runId);
    await writeEventsFile(
      runDir,
      largeOrchestratorTrail(runId, { terminalWorkflowId: "terminal-echo-workflow" })
        .trimEnd()
        .split("\n"),
    );

    const summaries = await listRunSummaries({ cwd });
    expect(summaries).toHaveLength(1);
    expect(summaries[0]).toMatchObject({
      runId,
      status: "completed",
      workflowId: "orchestrator",
      trackWarning: expect.stringContaining("65536"),
      track: expect.objectContaining({ workflowId: "orchestrator" }),
    });
  });

  it("omits the root workflow id when the first line exceeds the head bound", async () => {
    const runId = "head-unparseable-run";
    const { cwd, runDir } = await createRunDir("trailstep-run-summaries-head-", runId);
    const lines = [
      eventLine({
        id: "event-started",
        runId,
        workflowId: "orchestrator",
        type: "workflow.started",
        timestamp: "2026-08-01T00:00:00.000Z",
        payload: { input: {}, padding: "x".repeat(70 * 1024) },
      }),
      ...Array.from({ length: 120 }, (_, index) =>
        eventLine({
          id: `event-pad-${index}`,
          runId,
          workflowId: "child-workflow",
          type: "step.started",
          stepId: "pad-step",
          timestamp: "2026-08-01T00:00:02.000Z",
          payload: { branchId: "child-branch", padding: "x".repeat(900) },
        }),
      ),
      eventLine({
        id: "event-child-branch",
        runId,
        workflowId: "orchestrator",
        type: "branch.created",
        timestamp: "2026-08-01T00:00:03.000Z",
        payload: {
          branchId: "child-branch",
          parentBranchId: "root",
          workflowId: "child-workflow",
          source: "split root",
          failurePolicy: "fail-fast",
        },
      }),
    ];
    await writeEventsFile(runDir, lines);
    await writeLiveRunLock(runDir, runId);

    const summaries = await listRunSummaries({ cwd });
    expect(summaries).toHaveLength(1);
    expect(summaries[0]?.status).toBe("active");
    expect(summaries[0]?.workflowId).toBeUndefined();
    expect(summaries[0]).not.toHaveProperty("workflowId");
    expect(summaries[0]?.track?.workflowId).toBeUndefined();
    expect(
      summaries[0]?.track?.branches.find((branch) => branch.branchId === "child-branch")
        ?.workflowId,
    ).toBe("child-workflow");
  });

  it("derives root workflow id from the root branch identity, never child or last events", async () => {
    const runId = "root-branch-identity-run";
    const { cwd, runDir } = await createRunDir("trailstep-run-summaries-root-branch-", runId);
    await writeEventsFile(runDir, [
      eventLine({
        id: "event-root-branch",
        runId,
        workflowId: "envelope-root-workflow",
        type: "branch.created",
        timestamp: "2026-08-01T00:00:00.000Z",
        payload: {
          branchId: "root",
          branchKey: "0",
          workflowId: "root-branch-workflow",
          source: "start",
          failurePolicy: "fail-fast",
        },
      }),
      eventLine({
        id: "event-child-branch",
        runId,
        workflowId: "envelope-child-workflow",
        type: "branch.created",
        timestamp: "2026-08-01T00:00:01.000Z",
        payload: {
          branchId: "child-branch",
          parentBranchId: "root",
          workflowId: "child-workflow",
          source: "split root",
          failurePolicy: "fail-fast",
        },
      }),
      eventLine({
        id: "event-last-step",
        runId,
        workflowId: "envelope-last-workflow",
        type: "step.started",
        stepId: "pad-step",
        timestamp: "2026-08-01T00:00:02.000Z",
      }),
    ]);

    const summaries = await listRunSummaries({ cwd });
    expect(summaries).toHaveLength(1);
    expect(summaries[0]).toMatchObject({
      runId,
      status: "stale",
      workflowId: "root-branch-workflow",
      track: expect.objectContaining({
        workflowId: "root-branch-workflow",
        branches: expect.arrayContaining([
          expect.objectContaining({ branchId: "child-branch", workflowId: "child-workflow" }),
        ]),
      }),
    });

    const childOnlyRunId = "child-only-identity-run";
    const childOnly = await createRunDir("trailstep-run-summaries-child-only-", childOnlyRunId);
    await writeEventsFile(childOnly.runDir, [
      eventLine({
        id: "event-child-branch",
        runId: childOnlyRunId,
        workflowId: "envelope-child-workflow",
        type: "branch.created",
        timestamp: "2026-08-01T00:00:00.000Z",
        payload: {
          branchId: "child-branch",
          parentBranchId: "root",
          workflowId: "child-workflow",
          source: "split root",
          failurePolicy: "fail-fast",
        },
      }),
      eventLine({
        id: "event-last-step",
        runId: childOnlyRunId,
        workflowId: "envelope-last-workflow",
        type: "step.started",
        stepId: "pad-step",
        timestamp: "2026-08-01T00:00:01.000Z",
        payload: { branchId: "child-branch" },
      }),
    ]);
    const childOnlySummaries = await listRunSummaries({ cwd: childOnly.cwd });
    expect(childOnlySummaries).toHaveLength(1);
    expect(childOnlySummaries[0]?.workflowId).toBeUndefined();
    expect(childOnlySummaries[0]?.track?.workflowId).toBeUndefined();
  });
});

describe("blocked workflow output summary status", () => {
  it("maps a completed terminal with blocked output to summary status blocked", async () => {
    const runId = "blocked-output-terminal-run";
    const { cwd, runDir } = await createRunDir("trailstep-run-summaries-blocked-", runId);
    await writeEventsFile(runDir, [
      eventLine({
        id: "event-started",
        runId,
        workflowId: "agent-cell",
        type: "workflow.started",
        timestamp: "2026-08-01T00:00:00.000Z",
      }),
      eventLine({
        id: "event-completed",
        runId,
        workflowId: "agent-cell",
        type: "workflow.completed",
        timestamp: "2026-08-01T00:00:01.000Z",
        payload: {
          output: { status: "blocked", summary: "Agent cell exceeded maxTurns." },
        },
      }),
    ]);

    await expect(listRunSummaries({ cwd })).resolves.toEqual([
      expect.objectContaining({
        runId,
        status: "blocked",
        workflowId: "agent-cell",
        lastTimestamp: "2026-08-01T00:00:01.000Z",
      }),
    ]);
  });

  it("keeps a completed terminal with a normal output as completed", async () => {
    const runId = "normal-completed-output-run";
    const { cwd, runDir } = await createRunDir("trailstep-run-summaries-completed-", runId);
    await writeEventsFile(runDir, [
      eventLine({
        id: "event-started",
        runId,
        workflowId: "agent-cell",
        type: "workflow.started",
        timestamp: "2026-08-01T00:00:00.000Z",
      }),
      eventLine({
        id: "event-completed",
        runId,
        workflowId: "agent-cell",
        type: "workflow.completed",
        timestamp: "2026-08-01T00:00:01.000Z",
        payload: { output: { status: "completed", summary: "done" } },
      }),
    ]);

    await expect(listRunSummaries({ cwd })).resolves.toEqual([
      expect.objectContaining({ runId, status: "completed" }),
    ]);
  });

  it("does not project blocked status from an earlier closed cycle after reopen", async () => {
    const runId = "reopened-after-blocked-run";
    const { cwd, runDir } = await createRunDir("trailstep-run-summaries-reopen-blocked-", runId);
    await writeEventsFile(runDir, [
      eventLine({
        id: "event-started",
        runId,
        workflowId: "agent-cell",
        type: "workflow.started",
        timestamp: "2026-08-01T00:00:00.000Z",
      }),
      eventLine({
        id: "event-completed",
        runId,
        workflowId: "agent-cell",
        type: "workflow.completed",
        timestamp: "2026-08-01T00:00:01.000Z",
        payload: { output: { status: "blocked" } },
      }),
      eventLine({
        id: "event-resumed",
        runId,
        workflowId: "agent-cell",
        type: "workflow.resumed",
        timestamp: "2026-08-01T00:00:02.000Z",
      }),
      eventLine({
        id: "event-step",
        runId,
        workflowId: "agent-cell",
        type: "step.started",
        stepId: "next-step",
        timestamp: "2026-08-01T00:00:03.000Z",
      }),
    ]);
    await writeLiveRunLock(runDir, runId);

    const summaries = await listRunSummaries({ cwd });
    expect(summaries).toHaveLength(1);
    expect(summaries[0]).toEqual(
      expect.objectContaining({
        runId,
        status: "active",
        lastTimestamp: "2026-08-01T00:00:03.000Z",
      }),
    );
  });

  it("does not classify an incomplete trail without a completed terminal as blocked", async () => {
    const runId = "incomplete-blocked-negative-run";
    const { cwd, runDir } = await createRunDir(
      "trailstep-run-summaries-incomplete-blocked-",
      runId,
    );
    await writeEventsFile(runDir, largeOrchestratorTrail(runId).trimEnd().split("\n"));
    await writeLiveRunLock(runDir, runId);

    const summaries = await listRunSummaries({ cwd });
    expect(summaries).toHaveLength(1);
    expect(summaries[0]).toEqual(
      expect.objectContaining({
        runId,
        status: "active",
        workflowId: "orchestrator",
        trackWarning: expect.stringContaining("65536"),
      }),
    );

    const deadRunId = "incomplete-dead-blocked-negative-run";
    const dead = await createRunDir("trailstep-run-summaries-incomplete-dead-", deadRunId);
    await writeEventsFile(dead.runDir, largeOrchestratorTrail(deadRunId).trimEnd().split("\n"));

    await expect(listRunSummaries({ cwd: dead.cwd })).resolves.toEqual([
      expect.objectContaining({ runId: deadRunId, status: "unknown" }),
    ]);
  });
});

describe("listRunSummaries limits", () => {
  it("bounds the number of scanned hot runs deterministically and honours a zero deadline", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-summary-limits-"));
    const runsRoot = join(cwd, ".trailstep", "runs");
    for (const runId of ["run-a", "run-b", "run-c"]) {
      const runDir = join(runsRoot, runId);
      await mkdir(runDir, { recursive: true });
      await writeFile(
        join(runDir, "events.jsonl"),
        `${eventLine({
          id: `evt-${runId}`,
          runId,
          workflowId: "workflow-1",
          type: "workflow.completed",
          timestamp: "2026-08-01T00:00:00.000Z",
          payload: { output: {} },
        })}\n`,
        "utf8",
      );
    }

    const limited = await listRunSummaries({ cwd, runsRoot, limits: { maxRuns: 2 } });
    expect(limited.map((summary) => summary.runId).sort()).toEqual(["run-a", "run-b"]);

    const expired = await listRunSummaries({ cwd, runsRoot, limits: { deadlineMs: 0 } });
    expect(expired).toEqual([]);
  });
});

describe("listRunSummaries archived manifests", () => {
  async function writeArchiveManifestFixture(
    entry: string,
    text: string,
  ): Promise<{
    readonly cwd: string;
    readonly runsRoot: string;
  }> {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-summary-archive-"));
    const runsRoot = join(cwd, ".trailstep", "runs");
    const archiveDir = join(runsRoot, ".archive");
    await mkdir(archiveDir, { recursive: true });
    await writeFile(join(archiveDir, entry), text, "utf8");
    return { cwd, runsRoot };
  }

  it("summarizes a valid archived manifest with its payload path", async () => {
    const { cwd, runsRoot } = await writeArchiveManifestFixture(
      "valid-run.manifest.json",
      `${JSON.stringify({
        schemaVersion: 2,
        payloadFormat: "tar.gz",
        runId: "valid-run",
        workflowId: "workflow-a",
        lastTimestamp: "2026-01-01T00:00:00.000Z",
      })}\n`,
    );

    const summaries = await listRunSummaries({ cwd, runsRoot });
    expect(summaries).toEqual([
      expect.objectContaining({
        runId: "valid-run",
        runDir: join(runsRoot, ".archive", "valid-run.tar.gz"),
        status: "archived",
        workflowId: "workflow-a",
        lastTimestamp: "2026-01-01T00:00:00.000Z",
      }),
    ]);
  });

  it("warns with the shared parser problem for a malformed archived manifest", async () => {
    const { cwd, runsRoot } = await writeArchiveManifestFixture(
      "broken-manifest.manifest.json",
      "{not json\n",
    );

    const summaries = await listRunSummaries({ cwd, runsRoot });
    expect(summaries).toEqual([
      expect.objectContaining({
        runId: "broken-manifest",
        runDir: join(runsRoot, ".archive", "broken-manifest.manifest.json"),
        status: "unknown",
        warning: expect.stringContaining(
          "Warning: Could not read archived run manifest broken-manifest.manifest.json:",
        ),
      }),
    ]);
    expect(summaries[0]?.warning).toMatch(/not valid JSON/u);
  });

  it("warns for an unsupported archived manifest version", async () => {
    const { cwd, runsRoot } = await writeArchiveManifestFixture(
      "v3-archived.manifest.json",
      `${JSON.stringify({
        schemaVersion: 3,
        payloadFormat: "tar.gz",
        runId: "v3-archived",
        status: "completed",
      })}\n`,
    );

    const summaries = await listRunSummaries({ cwd, runsRoot });
    expect(summaries).toEqual([
      expect.objectContaining({
        runId: "v3-archived",
        status: "unknown",
        warning: expect.stringContaining("unsupported schemaVersion"),
      }),
    ]);
  });

  it("warns when an archived manifest runId disagrees with its file name", async () => {
    const { cwd, runsRoot } = await writeArchiveManifestFixture(
      "expected-run.manifest.json",
      `${JSON.stringify({
        schemaVersion: 2,
        payloadFormat: "tar.gz",
        runId: "other-run",
        status: "completed",
      })}\n`,
    );

    const summaries = await listRunSummaries({ cwd, runsRoot });
    expect(summaries).toEqual([
      expect.objectContaining({
        runId: "expected-run",
        status: "unknown",
        warning: expect.stringContaining("does not match its file name"),
      }),
    ]);
  });
});
