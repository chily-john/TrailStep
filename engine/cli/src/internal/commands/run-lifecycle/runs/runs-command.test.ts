import { mkdir, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { listRunSummaries } from "@trailstep/core";
import { describe, expect, it } from "vitest";

import { main } from "../../../../index.js";
import { markProjectRoot } from "../../../../test-support/project-root-fixture.js";

describe("runs command", () => {
  it("prints compact branch status context for parallel track runs", async ({ task }) => {
    const cwd = join(
      "node_modules",
      ".tmp-trailstep-runs-command-tests",
      `${task.id}-parallel-human`,
    );
    await writeParallelTrackFixture(cwd);
    const lines: string[] = [];

    await expect(
      main({
        argv: ["runs"],
        cwd,
        io: { writeLine: (line) => lines.push(line), writeError: (line) => lines.push(line) },
      }),
    ).resolves.toBe(0);

    const output = lines.join("\n");
    // The branch trail plus terminal workflow.failed event projects failed
    // without reading any legacy track or branch snapshot files.
    expect(output).toContain("parallel-track-run [failed]");
    expect(output).toContain("branch-1 done");
    expect(output).toContain("branch-2 failed");
    expect(output).toContain("beta exploded");
  });

  it("emits structured branch summaries for parallel track runs as json", async ({ task }) => {
    const cwd = join(
      "node_modules",
      ".tmp-trailstep-runs-command-tests",
      `${task.id}-parallel-json`,
    );
    await writeParallelTrackFixture(cwd);
    const lines: string[] = [];

    await expect(
      main({
        argv: ["runs", "--json"],
        cwd,
        io: { writeLine: (line) => lines.push(line), writeError: (line) => lines.push(line) },
      }),
    ).resolves.toBe(0);

    const summaries = JSON.parse(lines.join("\n")) as unknown;
    expect(summaries).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          runId: "parallel-track-run",
          track: expect.objectContaining({
            runId: "parallel-track-run",
            status: "failed",
            branches: [
              expect.objectContaining({ branchId: "branch-1", status: "done" }),
              expect.objectContaining({
                branchId: "branch-2",
                status: "failed",
                failure: expect.objectContaining({ message: "beta exploded" }),
              }),
            ],
          }),
        }),
      ]),
    );
  });

  it("labels a blocked-output run as blocked in human output and JSON", async ({ task }) => {
    const cwd = join("node_modules", ".tmp-trailstep-runs-command-tests", `${task.id}-blocked`);
    const runDir = join(cwd, ".trailstep", "runs", "blocked-output-run");
    await mkdir(runDir, { recursive: true });
    const timestamp = new Date(Date.now() - 60_000).toISOString();
    await writeFile(
      join(runDir, "events.jsonl"),
      `${[
        eventLine({
          id: "event-1",
          type: "workflow.started",
          timestamp,
          runId: "blocked-output-run",
        }),
        eventLine({
          id: "event-2",
          type: "workflow.completed",
          timestamp,
          runId: "blocked-output-run",
          payload: { output: { status: "blocked", summary: "Agent cell exceeded maxTurns." } },
        }),
      ].join("\n")}\n`,
      "utf8",
    );

    const humanLines: string[] = [];
    await expect(
      main({
        argv: ["runs"],
        cwd,
        io: { writeLine: (line) => humanLines.push(line), writeError: () => undefined },
      }),
    ).resolves.toBe(0);
    expect(humanLines.join("\n")).toContain("blocked-output-run [blocked]");

    const jsonLines: string[] = [];
    await expect(
      main({
        argv: ["runs", "--json"],
        cwd,
        io: { writeLine: (line) => jsonLines.push(line), writeError: () => undefined },
      }),
    ).resolves.toBe(0);
    const summaries = JSON.parse(jsonLines.join("\n")) as readonly {
      readonly runId: string;
      readonly status: string;
    }[];
    expect(summaries.find((summary) => summary.runId === "blocked-output-run")?.status).toBe(
      "blocked",
    );
  });

  it("excludes retried-successful runs from recent failed section", async ({ task }) => {
    const cwd = join("node_modules", ".tmp-trailstep-runs-command-tests", task.id);
    const runDir = join(cwd, ".trailstep", "runs", "retried-successful-run");
    await mkdir(runDir, { recursive: true });
    await writeFile(
      join(runDir, "events.jsonl"),
      `${[
        eventLine({
          id: "event-1",
          type: "workflow.started",
          timestamp: new Date(Date.now() - 60_000).toISOString(),
        }),
        eventLine({
          id: "failed-event",
          type: "step.failed",
          stepId: "review",
          timestamp: new Date(Date.now() - 60_000).toISOString(),
          payload: { failure: { message: "review failed" } },
        }),
        eventLine({
          id: "event-3",
          type: "workflow.retryStarted",
          timestamp: new Date(Date.now() - 60_000).toISOString(),
          payload: { sourceFailureEventId: "failed-event" },
        }),
        eventLine({
          id: "event-4",
          type: "step.started",
          stepId: "review",
          timestamp: new Date(Date.now() - 60_000).toISOString(),
        }),
        eventLine({
          id: "event-5",
          type: "step.completed",
          stepId: "review",
          timestamp: new Date(Date.now() - 60_000).toISOString(),
        }),
        eventLine({
          id: "event-6",
          type: "workflow.completed",
          timestamp: new Date(Date.now() - 60_000).toISOString(),
        }),
      ].join("\n")}\n`,
      "utf8",
    );

    const lines: string[] = [];

    await expect(
      main({
        argv: ["runs"],
        cwd,
        io: { writeLine: (line) => lines.push(line), writeError: (line) => lines.push(line) },
      }),
    ).resolves.toBe(0);

    const output = lines.join("\n");
    const recentFailedSection = output.slice(
      output.indexOf("Recent failed runs (last 7 days):"),
      output.indexOf("All runs:"),
    );
    const allRunsSection = output.slice(output.indexOf("All runs:"));

    expect(recentFailedSection).not.toContain("retried-successful-run");
    expect(allRunsSection).toContain("retried-successful-run [completed]");
  });

  it("reports trail-backed statuses for running and event-less runs and hides staging", async ({
    task,
  }) => {
    const cwd = join("node_modules", ".tmp-trailstep-runs-command-tests", `${task.id}-eventless`);
    const runsRoot = join(cwd, ".trailstep", "runs");
    await writeTrackRun(runsRoot, "fresh-track-run", process.pid, { liveLock: true });
    await writeTrackRun(runsRoot, "dead-owner-run", 2_147_483_647);
    await mkdir(join(runsRoot, "legacy-eventless-run"), { recursive: true });
    await writeTrackRun(join(runsRoot, ".staging"), "phantom-run", process.pid, { liveLock: true });
    const lines: string[] = [];

    await expect(
      main({
        argv: ["runs"],
        cwd,
        io: { writeLine: (line) => lines.push(line), writeError: (line) => lines.push(line) },
      }),
    ).resolves.toBe(0);

    const output = lines.join("\n");
    const activeSection = output.slice(
      output.indexOf("Active runs:"),
      output.indexOf("Recent failed runs (last 7 days):"),
    );
    const allRunsSection = output.slice(output.indexOf("All runs:"));

    expect(activeSection).toContain("fresh-track-run [active]");
    expect(allRunsSection).toContain("dead-owner-run [stale]");
    expect(allRunsSection).toContain("legacy-eventless-run [stale]");
    expect(output).toContain("orphaned");
    expect(output).not.toContain("phantom-run");
  });

  it("agrees with core summaries for running and stale runs", async ({ task }) => {
    const cwd = join("node_modules", ".tmp-trailstep-runs-command-tests", `${task.id}-agreement`);
    const runsRoot = join(cwd, ".trailstep", "runs");
    await writeTrackRun(runsRoot, "live-track-run", process.pid, { liveLock: true });
    await writeTrackRun(runsRoot, "dead-track-run", 2_147_483_647);

    const coreStatuses = (await listRunSummaries({ cwd, runsRoot })).map(
      (summary) => `${summary.runId}:${summary.status}`,
    );
    const lines: string[] = [];
    await expect(
      main({
        argv: ["runs", "--json"],
        cwd,
        io: { writeLine: (line) => lines.push(line), writeError: (line) => lines.push(line) },
      }),
    ).resolves.toBe(0);
    const cliStatuses = (
      JSON.parse(lines.join("\n")) as readonly { readonly runId: string; readonly status: string }[]
    ).map((summary) => `${summary.runId}:${summary.status}`);

    expect(cliStatuses).toEqual(coreStatuses);
    expect([...coreStatuses].sort()).toEqual(["dead-track-run:stale", "live-track-run:active"]);
  });

  it("reports a >64KiB live-locked orchestrator run as active with root id and tail warning", async ({
    task,
  }) => {
    const cwd = join("node_modules", ".tmp-trailstep-runs-command-tests", `${task.id}-large-live`);
    const runsRoot = join(cwd, ".trailstep", "runs");
    const runId = "large-live-orchestrator-run";
    const runDir = join(runsRoot, runId);
    await mkdir(runDir, { recursive: true });
    const lines: string[] = [
      eventLine({
        id: "event-started",
        runId,
        workflowId: "orchestrator",
        type: "workflow.started",
        timestamp: new Date(Date.now() - 60_000).toISOString(),
        payload: { input: {} },
      }),
      eventLine({
        id: "event-root-branch",
        runId,
        workflowId: "orchestrator",
        type: "branch.created",
        timestamp: new Date(Date.now() - 60_000).toISOString(),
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
          timestamp: new Date(Date.now() - 60_000).toISOString(),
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
        timestamp: new Date(Date.now() - 60_000).toISOString(),
        payload: {
          branchId: "child-branch",
          parentBranchId: "root",
          workflowId: "child-workflow",
          source: "split root",
          failurePolicy: "fail-fast",
        },
      }),
    );
    await writeFile(join(runDir, "events.jsonl"), `${lines.join("\n")}\n`, "utf8");
    await writeFile(
      join(runDir, "run.lock"),
      JSON.stringify({
        schemaVersion: 1,
        runId,
        pid: process.pid,
        startedAt: new Date(Date.now() - 60_000).toISOString(),
        lastHeartbeatAt: new Date(Date.now() - 60_000).toISOString(),
        nonce: "runs-command-large-live-lock",
      }),
      "utf8",
    );
    const linesOut: string[] = [];

    await expect(
      main({
        argv: ["runs", "--json"],
        cwd,
        io: {
          writeLine: (line) => linesOut.push(line),
          writeError: (line) => linesOut.push(line),
        },
      }),
    ).resolves.toBe(0);

    const summaries = JSON.parse(linesOut.join("\n")) as readonly Record<string, unknown>[];
    expect(summaries).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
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
        }),
      ]),
    );
  });

  it("lists a run named like the retired legacy staging pattern", async ({ task }) => {
    const cwd = join("node_modules", ".tmp-trailstep-runs-command-tests", `${task.id}-legacy-name`);
    const runsRoot = join(cwd, ".trailstep", "runs");
    const runName = ".legit-run.tmp-abc123";
    await writeTrackRun(runsRoot, runName, process.pid, { liveLock: true });
    await writeTrackRun(runsRoot, "created-after-it", process.pid, { liveLock: true });
    const lines: string[] = [];

    await expect(
      main({
        argv: ["runs"],
        cwd,
        io: { writeLine: (line) => lines.push(line), writeError: (line) => lines.push(line) },
      }),
    ).resolves.toBe(0);

    const output = lines.join("\n");
    expect(output).toContain(`${runName} [active]`);
    await expect(stat(join(runsRoot, runName))).resolves.toBeDefined();
  });
});

async function writeTrackRun(
  runsRoot: string,
  runId: string,
  ownerPid: number,
  options: { readonly emptyEvents?: boolean; readonly liveLock?: boolean } = {},
): Promise<void> {
  const runDir = join(runsRoot, runId);
  await mkdir(runDir, { recursive: true });
  if (options.emptyEvents === true) {
    await writeFile(join(runDir, "events.jsonl"), "", "utf8");
  } else {
    await writeFile(
      join(runDir, "events.jsonl"),
      `${eventLine({
        id: `started-${runId}`,
        runId,
        workflowId: "cli-runs-test",
        type: "workflow.started",
        timestamp: new Date(Date.now() - 60_000).toISOString(),
      })}\n`,
      "utf8",
    );
  }
  await writeFile(
    join(runDir, "track.json"),
    `${JSON.stringify({ runId, status: "running", ownerPid, branches: [] })}\n`,
    "utf8",
  );
  if (options.liveLock === true) {
    await writeFile(
      join(runDir, "run.lock"),
      JSON.stringify({
        schemaVersion: 1,
        runId,
        pid: process.pid,
        startedAt: new Date(Date.now() - 60_000).toISOString(),
        lastHeartbeatAt: new Date(Date.now() - 60_000).toISOString(),
        nonce: `runs-command-lock-${runId}`,
      }),
      "utf8",
    );
  }
}

async function writeParallelTrackFixture(cwd: string): Promise<void> {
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
    join(runDir, "events.jsonl"),
    `${[
      eventLine({
        id: "event-1",
        runId: "parallel-track-run",
        workflowId: "parent-workflow",
        type: "workflow.started",
        timestamp: new Date(Date.now() - 60_000).toISOString(),
      }),
      eventLine({
        id: "event-2",
        runId: "parallel-track-run",
        workflowId: "parent-workflow",
        type: "branch.created",
        timestamp: new Date(Date.now() - 60_000).toISOString(),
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
        id: "event-3",
        runId: "parallel-track-run",
        workflowId: "parent-workflow",
        type: "branch.statusChanged",
        timestamp: new Date(Date.now() - 60_000).toISOString(),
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
        id: "event-4",
        runId: "parallel-track-run",
        workflowId: "parent-workflow",
        type: "branch.created",
        timestamp: new Date(Date.now() - 60_000).toISOString(),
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
        id: "event-5",
        runId: "parallel-track-run",
        workflowId: "parent-workflow",
        type: "branch.statusChanged",
        timestamp: new Date(Date.now() - 60_000).toISOString(),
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
        id: "event-6",
        runId: "parallel-track-run",
        workflowId: "parent-workflow",
        type: "workflow.failed",
        timestamp: new Date(Date.now() - 60_000).toISOString(),
        payload: { failure: { code: "branch_failed", message: "beta exploded" } },
      }),
    ].join("\n")}\n`,
    "utf8",
  );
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

describe("runs command project scope", () => {
  it("lists runs at the project root from a nested directory (AS5-1)", async ({ task }) => {
    const root = join(
      "node_modules",
      ".tmp-trailstep-runs-command-tests",
      `${task.id}-project-scope`,
    );
    const cwd = join(root, "packages", "sub");
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    await mkdir(cwd, { recursive: true });
    await markProjectRoot(root);
    const runDir = join(root, ".trailstep", "runs", "nested-run");
    await mkdir(runDir, { recursive: true });
    await writeFile(
      join(runDir, "events.jsonl"),
      `${eventLine({ id: "e1", type: "workflow.started", timestamp: new Date(Date.now() - 60_000).toISOString(), runId: "nested-run" })}\n${eventLine({ id: "e2", type: "workflow.completed", timestamp: new Date(Date.now() - 60_000).toISOString(), runId: "nested-run" })}\n`,
      "utf8",
    );
    const lines: string[] = [];

    await expect(
      main({
        argv: ["runs"],
        cwd,
        io: { writeLine: (line) => lines.push(line), writeError: (line) => lines.push(line) },
      }),
    ).resolves.toBe(0);

    expect(lines.join("\n")).toContain("nested-run [completed]");
    await expect(stat(join(cwd, ".trailstep"))).rejects.toMatchObject({ code: "ENOENT" });
  });
});

describe("runs command machine stderr quiet", () => {
  it("keeps runs --json quiet when the storage lifecycle warns and keeps the human warning", async ({
    task,
  }) => {
    const machineCwd = join(
      "node_modules",
      ".tmp-trailstep-runs-command-tests",
      `${task.id}-lifecycle-json`,
    );
    const humanCwd = join(
      "node_modules",
      ".tmp-trailstep-runs-command-tests",
      `${task.id}-lifecycle-human`,
    );
    for (const cwd of [machineCwd, humanCwd]) {
      await rm(cwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
      await markProjectRoot(cwd);
      await mkdir(join(cwd, ".trailstep", "runs"), { recursive: true });
      // A directory at the state-file path makes recording the sweep outcome warn.
      await mkdir(join(cwd, ".trailstep", ".storage-lifecycle.json"), { recursive: true });
    }

    const machineLines: string[] = [];
    const machineErrors: string[] = [];
    await expect(
      main({
        argv: ["runs", "--json"],
        cwd: machineCwd,
        io: {
          writeLine: (line) => machineLines.push(line),
          writeError: (line) => machineErrors.push(line),
        },
      }),
    ).resolves.toBe(0);
    expect(machineErrors).toEqual([]);
    expect(JSON.parse(machineLines.join("\n"))).toEqual([]);

    const humanErrors: string[] = [];
    await expect(
      main({
        argv: ["runs"],
        cwd: humanCwd,
        io: { writeLine: () => undefined, writeError: (line) => humanErrors.push(line) },
      }),
    ).resolves.toBe(0);
    expect(humanErrors.join("\n")).toContain("could not record storage lifecycle state");
  });
});
