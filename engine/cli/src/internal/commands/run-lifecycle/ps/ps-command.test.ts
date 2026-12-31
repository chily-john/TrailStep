import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { main } from "../../../../index.js";

const baseTime = Date.parse("2026-12-31T12:00:00.000Z");

function eventLine(options: {
  readonly id: string;
  readonly runId: string;
  readonly workflowId?: string;
  readonly type: string;
  readonly timestamp: string;
  readonly stepId?: string;
  readonly payload?: Record<string, unknown>;
}): string {
  return JSON.stringify({
    id: options.id,
    runId: options.runId,
    workflowId: options.workflowId ?? "test-workflow",
    ...(options.stepId === undefined ? {} : { stepId: options.stepId }),
    type: options.type,
    timestamp: options.timestamp,
    schemaVersion: "v0",
    payload: options.payload ?? {},
  });
}

async function writeRun(
  runsRoot: string,
  runId: string,
  lines: readonly string[],
  options: { readonly liveLock?: boolean } = {},
): Promise<void> {
  const runDir = join(runsRoot, runId);
  await mkdir(runDir, { recursive: true });
  await writeFile(join(runDir, "events.jsonl"), `${lines.join("\n")}\n`, "utf8");
  if (options.liveLock === true) {
    await writeFile(
      join(runDir, "run.lock"),
      JSON.stringify({
        schemaVersion: 1,
        runId,
        pid: process.pid,
        startedAt: new Date(baseTime - 120_000).toISOString(),
        lastHeartbeatAt: new Date(baseTime - 60_000).toISOString(),
        nonce: `ps-command-lock-${runId}`,
      }),
      "utf8",
    );
  }
}

async function writeFleetFixture(cwd: string): Promise<void> {
  const runsRoot = join(cwd, ".trailstep", "runs");

  await writeRun(
    runsRoot,
    "active-run",
    [
      eventLine({
        id: "active-started",
        runId: "active-run",
        workflowId: "orchestrator",
        type: "workflow.started",
        timestamp: new Date(baseTime - 60_000).toISOString(),
      }),
      eventLine({
        id: "active-branch",
        runId: "active-run",
        workflowId: "orchestrator",
        type: "branch.created",
        timestamp: new Date(baseTime - 60_000).toISOString(),
        payload: {
          branchId: "root",
          branchKey: "0",
          workflowId: "orchestrator",
          source: "start",
          failurePolicy: "fail-fast",
        },
      }),
      eventLine({
        id: "active-step",
        runId: "active-run",
        workflowId: "orchestrator",
        type: "step.started",
        stepId: "decide",
        timestamp: new Date(baseTime - 10_000).toISOString(),
        payload: { branchId: "root" },
      }),
    ],
    { liveLock: true },
  );

  await writeRun(runsRoot, "waiting-run", [
    eventLine({
      id: "waiting-started",
      runId: "waiting-run",
      workflowId: "orchestrator",
      type: "workflow.started",
      timestamp: new Date(baseTime - 120_000).toISOString(),
    }),
    eventLine({
      id: "waiting-branch",
      runId: "waiting-run",
      workflowId: "orchestrator",
      type: "branch.created",
      timestamp: new Date(baseTime - 120_000).toISOString(),
      payload: {
        branchId: "root",
        branchKey: "0",
        workflowId: "orchestrator",
        source: "start",
        failurePolicy: "fail-fast",
      },
    }),
    eventLine({
      id: "waiting-wait",
      runId: "waiting-run",
      workflowId: "orchestrator",
      type: "wait.started",
      stepId: "ask-human",
      timestamp: new Date(baseTime - 30_000).toISOString(),
      payload: {
        waitId: "owner-answer",
        kind: "input",
        message: "Ship it?",
        artifactPaths: {
          requestFile: "steps/0003-ask-human/waits/owner-answer/request.json",
          answerFile: "steps/0003-ask-human/waits/owner-answer/answer.json",
        },
      },
    }),
    eventLine({
      id: "waiting-branch-waiting",
      runId: "waiting-run",
      workflowId: "orchestrator",
      type: "branch.statusChanged",
      timestamp: new Date(baseTime - 30_000).toISOString(),
      payload: {
        branchId: "root",
        status: "waiting",
        latestStepIndex: 3,
        latestStepId: "ask-human",
        wait: {
          stepId: "ask-human",
          waitId: "owner-answer",
          kind: "input",
          message: "Ship it?",
          artifactPaths: {
            requestFile: "steps/0003-ask-human/waits/owner-answer/request.json",
            answerFile: "steps/0003-ask-human/waits/owner-answer/answer.json",
          },
        },
      },
    }),
  ]);

  await writeRun(runsRoot, "stale-run", [
    eventLine({
      id: "stale-started",
      runId: "stale-run",
      workflowId: "agent-cell",
      type: "workflow.started",
      timestamp: new Date(baseTime - 90_000).toISOString(),
    }),
    eventLine({
      id: "stale-branch",
      runId: "stale-run",
      workflowId: "agent-cell",
      type: "branch.created",
      timestamp: new Date(baseTime - 90_000).toISOString(),
      payload: {
        branchId: "root",
        branchKey: "0",
        workflowId: "agent-cell",
        source: "start",
        failurePolicy: "fail-fast",
      },
    }),
    eventLine({
      id: "stale-step",
      runId: "stale-run",
      workflowId: "agent-cell",
      type: "step.started",
      stepId: "cell-turn",
      timestamp: new Date(baseTime - 80_000).toISOString(),
      payload: { branchId: "root" },
    }),
  ]);

  await writeRun(runsRoot, "done-run", [
    eventLine({
      id: "done-started",
      runId: "done-run",
      workflowId: "simple",
      type: "workflow.started",
      timestamp: new Date(baseTime - 200_000).toISOString(),
    }),
    eventLine({
      id: "done-branch",
      runId: "done-run",
      workflowId: "simple",
      type: "branch.created",
      timestamp: new Date(baseTime - 200_000).toISOString(),
      payload: {
        branchId: "root",
        branchKey: "0",
        workflowId: "simple",
        source: "start",
        failurePolicy: "fail-fast",
      },
    }),
    eventLine({
      id: "done-completed",
      runId: "done-run",
      workflowId: "simple",
      type: "workflow.completed",
      timestamp: new Date(baseTime - 190_000).toISOString(),
      payload: { output: { ok: true } },
    }),
  ]);
}

async function runPs(
  argv: readonly string[],
  options: { readonly signal?: AbortSignal } = {},
): Promise<{
  readonly cwd: string;
  readonly exitCode: number;
  readonly lines: string[];
  readonly errors: string[];
}> {
  const cwd = join(
    "node_modules",
    ".tmp-trailstep-ps-command-tests",
    `${Date.now()}-${Math.random().toString(16).slice(2)}`,
  );
  await rm(cwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  await writeFleetFixture(cwd);
  const lines: string[] = [];
  const errors: string[] = [];
  const exitCode = await main({
    argv,
    cwd,
    ...(options.signal === undefined ? {} : { signal: options.signal }),
    io: {
      writeLine: (line) => lines.push(line),
      writeError: (line) => errors.push(line),
    },
    runNameClock: () => new Date(baseTime),
  });
  return { cwd, exitCode, lines, errors };
}

describe("ps command", () => {
  it("shows a high-level fleet view with attention first and branch/cell detail", async () => {
    const result = await runPs(["ps"]);
    expect(result.exitCode).toBe(0);
    expect(result.errors).toEqual([]);
    const output = result.lines.join("\n");

    expect(output).toContain("TrailStep fleet — 3 shown");
    expect(output).toContain("waiting-run");
    expect(output).toContain('owner-answer "Ship it?"');
    expect(output).toContain("waiting-run branches: root=waiting@ask-human");
    expect(output).toContain("active-run");
    expect(output).toContain("stale-run");
    expect(output).not.toContain("done-run");
    expect(output.indexOf("waiting-run")).toBeLessThan(output.indexOf("stale-run"));
    expect(output.indexOf("stale-run")).toBeLessThan(output.indexOf("active-run"));
  });

  it("includes terminal history with --all", async () => {
    const result = await runPs(["ps", "--all"]);
    expect(result.exitCode).toBe(0);
    const output = result.lines.join("\n");
    expect(output).toContain("TrailStep fleet — 4 shown");
    expect(output).toContain("done-run");
  });

  it("emits one structured fleet snapshot with --json", async () => {
    const result = await runPs(["ps", "--json"]);
    expect(result.exitCode).toBe(0);
    expect(result.errors).toEqual([]);
    const snapshot = JSON.parse(result.lines.join("\n")) as {
      readonly generatedAt: string;
      readonly counts: Record<string, number>;
      readonly runs: readonly Record<string, unknown>[];
    };
    expect(snapshot.generatedAt).toBe(new Date(baseTime).toISOString());
    expect(snapshot.counts).toEqual({
      total: 3,
      active: 1,
      waiting: 1,
      attention: 2,
      terminal: 0,
    });
    expect(snapshot.runs.map((run) => run.runId)).toEqual([
      "waiting-run",
      "stale-run",
      "active-run",
    ]);
    expect(snapshot.runs[0]).toMatchObject({
      runId: "waiting-run",
      workflowId: "orchestrator",
      state: "waiting",
      attention: true,
      branchCount: 1,
      waits: [
        {
          branchId: "root",
          waitId: "owner-answer",
          stepId: "ask-human",
          kind: "input",
          message: "Ship it?",
          answerFile: "steps/0003-ask-human/waits/owner-answer/answer.json",
        },
      ],
      branches: [
        {
          branchId: "root",
          workflowId: "orchestrator",
          status: "waiting",
          stepId: "ask-human",
          waitId: "owner-answer",
        },
      ],
    });
    expect(snapshot.runs[1]).toMatchObject({ runId: "stale-run", state: "stale", attention: true });
    expect(snapshot.runs[2]).toMatchObject({
      runId: "active-run",
      state: "active",
      attention: false,
    });
  });

  it("includes terminal runs in --json --all", async () => {
    const result = await runPs(["ps", "--json", "--all"]);
    expect(result.exitCode).toBe(0);
    const snapshot = JSON.parse(result.lines.join("\n")) as {
      readonly counts: Record<string, number>;
      readonly runs: readonly Record<string, unknown>[];
    };
    expect(snapshot.counts).toMatchObject({ total: 4, terminal: 1 });
    expect(snapshot.runs.at(-1)).toMatchObject({ runId: "done-run", state: "completed" });
  });

  it("renders a frame and exits when the watch signal is already aborted", async () => {
    const controller = new AbortController();
    controller.abort();
    const result = await runPs(["ps", "--watch", "--interval-ms", "1"], {
      signal: controller.signal,
    });
    expect(result.exitCode).toBe(0);
    expect(result.lines.join("\n")).toContain("TrailStep fleet");
  });
});
