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
  options: {
    readonly signal?: AbortSignal;
    readonly isTTY?: boolean;
    readonly fixture?: (cwd: string) => Promise<void>;
    readonly onLine?: (line: string) => void;
  } = {},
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
  await (options.fixture ?? writeFleetFixture)(cwd);
  const lines: string[] = [];
  const errors: string[] = [];
  const exitCode = await main({
    argv,
    cwd,
    ...(options.signal === undefined ? {} : { signal: options.signal }),
    io: {
      writeLine: (line) => {
        lines.push(line);
        options.onLine?.(line);
      },
      writeError: (line) => errors.push(line),
      ...(options.isTTY === undefined ? {} : { isTTY: options.isTTY }),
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

  it("does not write a pre-abort frame when the watch signal is already aborted", async () => {
    const controller = new AbortController();
    controller.abort();
    const result = await runPs(["ps", "--watch", "--interval-ms", "1"], {
      signal: controller.signal,
    });
    expect(result.exitCode).toBe(0);
    expect(result.lines).toEqual([]);
  });

  it("redraws without ANSI clear sequences on non-TTY and clears on TTY", async () => {
    const nonTtyController = new AbortController();
    let nonTtyFrames = 0;
    const nonTty = await runPs(["ps", "--watch", "--interval-ms", "1"], {
      signal: nonTtyController.signal,
      isTTY: false,
      onLine: () => {
        nonTtyFrames += 1;
        if (nonTtyFrames >= 2) {
          nonTtyController.abort();
        }
      },
    });
    expect(nonTty.exitCode).toBe(0);
    expect(nonTty.lines).toHaveLength(2);
    expect(nonTty.lines.join("\n")).toContain("TrailStep fleet");
    expect(nonTty.lines[1]).not.toContain("\u001b[2J");

    const ttyController = new AbortController();
    let ttyFrames = 0;
    const tty = await runPs(["ps", "--watch", "--interval-ms", "1"], {
      signal: ttyController.signal,
      isTTY: true,
      onLine: () => {
        ttyFrames += 1;
        if (ttyFrames >= 2) {
          ttyController.abort();
        }
      },
    });
    expect(tty.exitCode).toBe(0);
    expect(tty.lines[1]?.startsWith("\u001b[2J\u001b[H")).toBe(true);
    expect(tty.lines[1]?.slice("\u001b[2J\u001b[H".length)).toContain("TrailStep fleet");
  });

  it("classifies wait.started-only runs as waiting with waits from the event fold", async () => {
    const fixture = async (cwd: string): Promise<void> => {
      const runsRoot = join(cwd, ".trailstep", "runs");
      await writeRun(runsRoot, "wait-started-only", [
        eventLine({
          id: "started",
          runId: "wait-started-only",
          workflowId: "orchestrator",
          type: "workflow.started",
          timestamp: new Date(baseTime - 60_000).toISOString(),
        }),
        eventLine({
          id: "branch",
          runId: "wait-started-only",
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
          id: "wait",
          runId: "wait-started-only",
          workflowId: "orchestrator",
          type: "wait.started",
          stepId: "ask-human",
          timestamp: new Date(baseTime - 30_000).toISOString(),
          payload: {
            waitId: "wait-only",
            kind: "input",
            message: "Proceed?",
            artifactPaths: {
              requestFile: "steps/0002-ask-human/waits/wait-only/request.json",
              answerFile: "steps/0002-ask-human/waits/wait-only/answer.json",
            },
          },
        }),
      ]);
    };

    const json = await runPs(["ps", "--json"], { fixture });
    expect(json.exitCode).toBe(0);
    expect(json.errors).toEqual([]);
    const snapshot = JSON.parse(json.lines.join("\n")) as {
      readonly counts: Record<string, number>;
      readonly runs: readonly Record<string, unknown>[];
    };
    expect(snapshot.counts).toMatchObject({ total: 1, active: 0, waiting: 1, attention: 1 });
    expect(snapshot.runs[0]).toMatchObject({
      runId: "wait-started-only",
      state: "waiting",
      attention: true,
      waits: [
        {
          branchId: "root",
          waitId: "wait-only",
          stepId: "ask-human",
          kind: "input",
          message: "Proceed?",
          requestFile: "steps/0002-ask-human/waits/wait-only/request.json",
          answerFile: "steps/0002-ask-human/waits/wait-only/answer.json",
        },
      ],
    });

    const human = await runPs(["ps"], { fixture });
    expect(human.exitCode).toBe(0);
    expect(human.lines.join("\n")).toContain('root:wait-only "Proceed?"');
    expect(human.lines.join("\n")).not.toContain("root:-");
  });

  it("keeps cancellation-pending live-locked wait runs active without attention", async () => {
    const fixture = async (cwd: string): Promise<void> => {
      const runsRoot = join(cwd, ".trailstep", "runs");
      const wait = {
        stepId: "ask-human",
        waitId: "approval",
        kind: "input",
        message: "Approve?",
        artifactPaths: {
          requestFile: "steps/ask-human/waits/approval/request.json",
          answerFile: "steps/ask-human/waits/approval/answer.json",
        },
      };
      await writeRun(
        runsRoot,
        "cancel-live-wait",
        [
          eventLine({
            id: "started",
            runId: "cancel-live-wait",
            workflowId: "orchestrator",
            type: "workflow.started",
            timestamp: new Date(baseTime - 60_000).toISOString(),
          }),
          eventLine({
            id: "branch",
            runId: "cancel-live-wait",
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
            id: "wait",
            runId: "cancel-live-wait",
            workflowId: "orchestrator",
            type: "wait.started",
            stepId: "ask-human",
            timestamp: new Date(baseTime - 30_000).toISOString(),
            payload: {
              waitId: "approval",
              kind: "input",
              message: "Approve?",
              artifactPaths: wait.artifactPaths,
            },
          }),
          eventLine({
            id: "waiting",
            runId: "cancel-live-wait",
            workflowId: "orchestrator",
            type: "branch.statusChanged",
            timestamp: new Date(baseTime - 30_000).toISOString(),
            payload: { branchId: "root", status: "waiting", latestStepIndex: 2, wait },
          }),
          eventLine({
            id: "cancel",
            runId: "cancel-live-wait",
            workflowId: "orchestrator",
            type: "workflow.cancelRequested",
            timestamp: new Date(baseTime - 20_000).toISOString(),
          }),
        ],
        { liveLock: true },
      );
    };

    const result = await runPs(["ps", "--json"], { fixture });
    expect(result.exitCode).toBe(0);
    const snapshot = JSON.parse(result.lines.join("\n")) as {
      readonly counts: Record<string, number>;
      readonly runs: readonly Record<string, unknown>[];
    };
    expect(snapshot.counts).toMatchObject({ total: 1, active: 1, waiting: 0, attention: 0 });
    expect(snapshot.runs[0]).toMatchObject({
      runId: "cancel-live-wait",
      state: "active",
      attention: false,
      waits: [],
    });
  });

  it("keeps incomplete-trail live-lock runs active even when tail branches look waiting", async () => {
    const fixture = async (cwd: string): Promise<void> => {
      const runsRoot = join(cwd, ".trailstep", "runs");
      const wait = {
        stepId: "ask-human",
        waitId: "approval",
        kind: "input",
        message: "Approve?",
        artifactPaths: {
          requestFile: "steps/ask-human/waits/approval/request.json",
          answerFile: "steps/ask-human/waits/approval/answer.json",
        },
      };
      await writeRun(
        runsRoot,
        "large-live-wait",
        [
          eventLine({
            id: "started",
            runId: "large-live-wait",
            workflowId: "orchestrator",
            type: "workflow.started",
            timestamp: new Date(baseTime - 60_000).toISOString(),
          }),
          eventLine({
            id: "padding",
            runId: "large-live-wait",
            workflowId: "orchestrator",
            type: "step.display",
            stepId: "padding",
            timestamp: new Date(baseTime - 50_000).toISOString(),
            payload: { message: "x".repeat(70_000) },
          }),
          eventLine({
            id: "wait",
            runId: "large-live-wait",
            workflowId: "orchestrator",
            type: "wait.started",
            stepId: "ask-human",
            timestamp: new Date(baseTime - 30_000).toISOString(),
            payload: {
              waitId: "approval",
              kind: "input",
              message: "Approve?",
              artifactPaths: wait.artifactPaths,
            },
          }),
          eventLine({
            id: "waiting",
            runId: "large-live-wait",
            workflowId: "orchestrator",
            type: "branch.statusChanged",
            timestamp: new Date(baseTime - 30_000).toISOString(),
            payload: { branchId: "root", status: "waiting", latestStepIndex: 2, wait },
          }),
        ],
        { liveLock: true },
      );
    };

    const result = await runPs(["ps", "--json"], { fixture });
    expect(result.exitCode).toBe(0);
    const snapshot = JSON.parse(result.lines.join("\n")) as {
      readonly counts: Record<string, number>;
      readonly runs: readonly Record<string, unknown>[];
    };
    expect(snapshot.counts).toMatchObject({ total: 1, active: 1, waiting: 0, attention: 0 });
    expect(snapshot.runs[0]).toMatchObject({
      runId: "large-live-wait",
      state: "active",
      attention: false,
      waits: [],
    });
  });

  it("projects failure details/retryable/step context and branch failures in JSON and human output", async () => {
    const fixture = async (cwd: string): Promise<void> => {
      const runsRoot = join(cwd, ".trailstep", "runs");
      const failure = {
        code: "step_execution_failed",
        message: "boom",
        details: { attempt: 1, nested: { key: "value" } },
        retryable: true,
      };
      await writeRun(runsRoot, "failed-run", [
        eventLine({
          id: "started",
          runId: "failed-run",
          workflowId: "orchestrator",
          type: "workflow.started",
          timestamp: new Date(baseTime - 60_000).toISOString(),
        }),
        eventLine({
          id: "root-branch",
          runId: "failed-run",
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
          id: "failed-branch",
          runId: "failed-run",
          workflowId: "orchestrator",
          type: "branch.created",
          timestamp: new Date(baseTime - 55_000).toISOString(),
          payload: {
            branchId: "child-branch",
            parentBranchId: "root",
            workflowId: "orchestrator",
            source: "split root",
            failurePolicy: "fail-fast",
          },
        }),
        eventLine({
          id: "failed-branch-status",
          runId: "failed-run",
          workflowId: "orchestrator",
          type: "branch.statusChanged",
          timestamp: new Date(baseTime - 40_000).toISOString(),
          payload: {
            branchId: "child-branch",
            status: "failed",
            latestStepIndex: 1,
            latestStepId: "child-step",
            failure: {
              code: "branch_failed",
              message: "child exploded",
              details: { branch: "child" },
              retryable: true,
            },
          },
        }),
        eventLine({
          id: "step-failed",
          runId: "failed-run",
          workflowId: "orchestrator",
          type: "step.failed",
          stepId: "run-step",
          timestamp: new Date(baseTime - 30_000).toISOString(),
          payload: { failure },
        }),
        eventLine({
          id: "workflow-failed",
          runId: "failed-run",
          workflowId: "orchestrator",
          type: "workflow.failed",
          timestamp: new Date(baseTime - 20_000).toISOString(),
          payload: { failure },
        }),
      ]);
    };

    const json = await runPs(["ps", "--json", "--all"], { fixture });
    expect(json.exitCode).toBe(0);
    const snapshot = JSON.parse(json.lines.join("\n")) as {
      readonly runs: readonly {
        readonly failure?: Record<string, unknown>;
        readonly branches: readonly {
          readonly branchId: string;
          readonly failure?: Record<string, unknown>;
        }[];
      }[];
    };
    expect(snapshot.runs[0]?.failure).toMatchObject({
      code: "step_execution_failed",
      message: "boom",
      details: { attempt: 1, nested: { key: "value" } },
      retryable: true,
      stepId: "run-step",
    });
    const failedBranch = snapshot.runs[0]?.branches.find(
      (branch) => branch.branchId === "child-branch",
    );
    expect(failedBranch?.failure).toMatchObject({
      code: "branch_failed",
      message: "child exploded",
      details: { branch: "child" },
      retryable: true,
    });

    const human = await runPs(["ps", "--all"], { fixture });
    expect(human.exitCode).toBe(0);
    const output = human.lines.join("\n");
    expect(output).toContain("step run-step: step_execution_failed: boom (retryable)");
    expect(output).toContain('details={"attempt":1,"nested":{"key":"value"}}');
    expect(output).toContain(
      "branch child-branch failure: branch_failed: child exploded (retryable)",
    );
  });

  it("reports unknown cancellation-pending wait states and surfaces run warnings in human output", async () => {
    const fixture = async (cwd: string): Promise<void> => {
      const runsRoot = join(cwd, ".trailstep", "runs");
      await writeRun(runsRoot, "unknown-cancel-wait", [
        eventLine({
          id: "started",
          runId: "unknown-cancel-wait",
          workflowId: "orchestrator",
          type: "workflow.started",
          timestamp: new Date(baseTime - 60_000).toISOString(),
        }),
        eventLine({
          id: "wait",
          runId: "unknown-cancel-wait",
          workflowId: "orchestrator",
          type: "wait.started",
          stepId: "ask-human",
          timestamp: new Date(baseTime - 50_000).toISOString(),
          payload: { waitId: "approval", message: "Approve?" },
        }),
        eventLine({
          id: "cancel",
          runId: "unknown-cancel-wait",
          workflowId: "orchestrator",
          type: "workflow.cancelRequested",
          timestamp: new Date(baseTime - 40_000).toISOString(),
        }),
      ]);
      const unreadable = join(runsRoot, "unreadable-run");
      await mkdir(join(unreadable, "events.jsonl"), { recursive: true });
    };

    const json = await runPs(["ps", "--json"], { fixture });
    expect(json.exitCode).toBe(0);
    const snapshot = JSON.parse(json.lines.join("\n")) as {
      readonly runs: readonly {
        readonly runId: string;
        readonly state: string;
        readonly attention: boolean;
        readonly warnings?: readonly string[];
      }[];
    };
    expect(snapshot.runs.find((run) => run.runId === "unknown-cancel-wait")).toMatchObject({
      state: "unknown",
      attention: true,
    });
    const unreadable = snapshot.runs.find((run) => run.runId === "unreadable-run");
    expect(unreadable?.warnings?.length).toBeGreaterThan(0);

    const human = await runPs(["ps"], { fixture });
    expect(human.exitCode).toBe(0);
    expect(human.lines.join("\n")).toContain("unreadable-run warning:");
  });

  it("sorts timestamps by parsed instant rather than locale string order", async () => {
    const fixture = async (cwd: string): Promise<void> => {
      const runsRoot = join(cwd, ".trailstep", "runs");
      await writeRun(runsRoot, "older-offset-run", [
        eventLine({
          id: "started",
          runId: "older-offset-run",
          workflowId: "orchestrator",
          type: "workflow.started",
          timestamp: "2026-12-31T13:00:00.000+02:00",
        }),
      ]);
      await writeRun(runsRoot, "newer-utc-run", [
        eventLine({
          id: "started",
          runId: "newer-utc-run",
          workflowId: "orchestrator",
          type: "workflow.started",
          timestamp: "2026-12-31T12:00:00.000Z",
        }),
      ]);
    };

    const result = await runPs(["ps", "--json"], { fixture });
    expect(result.exitCode).toBe(0);
    const snapshot = JSON.parse(result.lines.join("\n")) as {
      readonly runs: readonly { readonly runId: string }[];
    };
    expect(snapshot.runs.map((run) => run.runId)).toEqual(["newer-utc-run", "older-offset-run"]);
  });

  it("emits a machine JSON usage_error for bad ps args with --json", async () => {
    for (const argv of [
      ["ps", "--json", "--interval-ms", "nope"],
      ["ps", "--interval-ms", "nope", "--json"],
      ["ps", "--json", "--watch"],
    ]) {
      const result = await runPs(argv);
      expect(result.exitCode).toBe(1);
      expect(result.lines).toEqual([]);
      expect(result.errors).toHaveLength(1);
      const payload = JSON.parse(result.errors[0] as string) as {
        readonly error?: {
          readonly code?: unknown;
          readonly message?: unknown;
          readonly details?: unknown;
        };
      };
      expect(payload.error?.code).toBe("usage_error");
      expect(payload.error?.message).toEqual(expect.any(String));
      expect(payload.error?.message).not.toContain("\n");
      expect(payload.error?.message).not.toContain("Cancellation lifecycle:");
      expect(payload.error?.details).toEqual({});
    }
  });
});
