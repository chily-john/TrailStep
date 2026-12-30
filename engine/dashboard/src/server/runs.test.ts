import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { authoring, listRunSummaries, runWorkflow } from "@trailstep/core";
import { describe, expect } from "vitest";
import { it, withEnv } from "../../test/fixtures/dashboard-test-fixtures";
import { listRuns } from "./runs";

const workflowCompletedEvent = {
  id: "event-2",
  runId: "run-a",
  workflowId: "local-dashboard",
  type: "workflow.completed",
  timestamp: "2026-01-02T03:04:05.000Z",
  schemaVersion: "v0",
  payload: {},
};

const workflowStartedEvent = {
  id: "event-1",
  runId: "run-a",
  workflowId: "local-dashboard",
  type: "workflow.started",
  timestamp: "2026-01-02T03:00:00.000Z",
  schemaVersion: "v0",
  payload: {},
};

describe("dashboard run listing", () => {
  it("lists local runs with latest status from core readRunEvents", async ({ cwd }) => {
    const runDir = join(cwd, ".trailstep", "runs", "run-a");
    await mkdir(runDir, { recursive: true });
    await writeFile(
      join(runDir, "events.jsonl"),
      `${JSON.stringify(workflowStartedEvent)}\n${JSON.stringify(workflowCompletedEvent)}\n`,
      "utf8",
    );

    await expect(listRuns({ cwd })).resolves.toEqual([
      {
        runId: "run-a",
        path: runDir,
        status: "completed",
        latestTimestamp: "2026-01-02T03:04:05.000Z",
      },
    ]);
  });

  it("lists a runtime-generated run from real core artifacts", async ({ cwd }) => {
    const workflow = {
      id: "dashboard-generated-run",
      inputShape: { task: "string" as const },
      outputShape: { ok: "boolean" as const },
      start(input: { task: string }) {
        return authoring.step({ id: "work" }).do(() => authoring.done({ ok: true }))(input);
      },
    };
    const result = await runWorkflow({
      workflow,
      input: { task: "observe" },
      runName: "generated-run",
      cwd,
    });
    expect(result.status).toBe("success");
    if (result.status !== "success") {
      return;
    }

    await expect(listRuns({ cwd })).resolves.toEqual([
      {
        runId: "generated-run",
        path: result.runDir,
        status: "completed",
        latestTimestamp: expect.any(String),
      },
    ]);
    const events = await readFile(join(result.runDir, "events.jsonl"), "utf8");
    expect(events).toContain('"type":"workflow.started"');
    expect(events).toContain('"type":"workflow.completed"');
  });

  it("does not list reserved infrastructure as a run", async ({ cwd }) => {
    const runDir = join(cwd, ".trailstep", "runs", ".staging", "phantom-run");
    await mkdir(runDir, { recursive: true });
    await writeFile(
      join(runDir, "events.jsonl"),
      `${JSON.stringify({ ...workflowStartedEvent, runId: runDir })}\n`,
      "utf8",
    );

    await expect(listRuns({ cwd })).resolves.toEqual([]);
  });

  it("lists a run named like the retired legacy staging pattern", async ({ cwd }) => {
    const runName = ".legit-run.tmp-abc123";
    const runDir = join(cwd, ".trailstep", "runs", runName);
    await mkdir(runDir, { recursive: true });
    await writeFile(
      join(runDir, "events.jsonl"),
      `${JSON.stringify({ ...workflowStartedEvent, runId: runName })}\n`,
      "utf8",
    );

    // A started-only trail with no live lock is stale evidence of an
    // abandoned run; the projection reports stale from the canonical classifier.
    await expect(listRuns({ cwd })).resolves.toEqual([
      expect.objectContaining({ runId: runName, status: "stale" }),
    ]);
  });

  it("agrees with core summaries for event-less locked and dead tracks", async ({ cwd }) => {
    const runsRoot = join(cwd, ".trailstep", "runs");
    await writeTrackRun(runsRoot, "live-track-run", process.pid);
    await writeLiveLock(runsRoot, "live-track-run");
    await writeTrackRun(runsRoot, "dead-track-run", 2_147_483_647);

    const coreStatuses = (await listRunSummaries({ cwd, runsRoot })).map(
      (summary) => `${summary.runId}:${summary.status}`,
    );
    const dashboardStatuses = (await listRuns({ cwd })).map(
      (summary) => `${summary.runId}:${summary.status}`,
    );

    expect(dashboardStatuses).toEqual(coreStatuses);
    expect([...coreStatuses].sort()).toEqual(["dead-track-run:stale", "live-track-run:active"]);
  });

  it("honors TRAILSTEP_RUNS_ROOT instead of hardcoding .trailstep/runs (AS11-4)", async ({
    cwd,
  }) => {
    const customRunsRoot = join(cwd, "elsewhere", "runs");
    const runDir = join(customRunsRoot, "env-run");
    await mkdir(runDir, { recursive: true });
    await writeFile(
      join(runDir, "events.jsonl"),
      `${JSON.stringify(workflowStartedEvent)}\n${JSON.stringify(workflowCompletedEvent)}\n`,
      "utf8",
    );

    await expect(
      listRuns({ cwd, env: { TRAILSTEP_RUNS_ROOT: "elsewhere/runs" } }),
    ).resolves.toEqual([
      {
        runId: "env-run",
        path: runDir,
        status: "completed",
        latestTimestamp: "2026-01-02T03:04:05.000Z",
      },
    ]);

    await withEnv({ TRAILSTEP_RUNS_ROOT: customRunsRoot }, async () => {
      await expect(listRuns({ cwd })).resolves.toEqual([
        expect.objectContaining({ runId: "env-run", status: "completed" }),
      ]);
    });
  });
});

async function writeLiveLock(runsRoot: string, runId: string): Promise<void> {
  await writeFile(
    join(runsRoot, runId, "run.lock"),
    `${JSON.stringify({
      schemaVersion: 1,
      runId,
      pid: process.pid,
      startedAt: "2026-01-01T00:00:00.000Z",
      lastHeartbeatAt: "2026-01-01T00:00:00.000Z",
      nonce: `dashboard-lock-${runId}`,
    })}\n`,
    "utf8",
  );
}

async function writeTrackRun(runsRoot: string, runId: string, ownerPid: number): Promise<void> {
  const runDir = join(runsRoot, runId);
  await mkdir(runDir, { recursive: true });
  await writeFile(
    join(runDir, "track.json"),
    `${JSON.stringify({ runId, status: "running", ownerPid, branches: [] })}\n`,
    "utf8",
  );
}
