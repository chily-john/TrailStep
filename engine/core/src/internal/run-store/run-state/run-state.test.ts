import { mkdtemp, readFile, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";
import {
  contractEvents,
  loadContractMatrix,
} from "../../../../test/fixtures/run-state-contract-fixtures.js";
import { defineWorkflow, done, parallel, step } from "../../../api/authoring.js";
import type { Event } from "../../../contracts/events/events.types.js";
import type { RunState } from "../../../contracts/run-state/run-state.types.js";
import { classifyRunState, listRunSummaries, runWorkflow } from "../../../index.js";
import { readRunEvents } from "../artifacts/artifacts.js";
import {
  listCurrentPendingWaits,
  listPendingWaits,
  listWaitCancellationAmbiguities,
} from "../events/wait-events.js";
import { acquireRunLock, releaseRunLock } from "../run-lock/run-lock.js";
import {
  allocateBranchId,
  attemptBudget,
  branchKeyOf,
  deriveRunState,
  deriveRunStateFold,
  emptyRunState,
  foldRunStateEvents,
  matchPlannedBranch,
  openRunState,
  openRunStateFold,
  projectRunState,
  reduceRunState,
} from "./run-state.js";

function event(
  type: Event["type"],
  options: {
    readonly runId?: string;
    readonly workflowId?: string;
    readonly stepId?: string;
    readonly payload?: Record<string, unknown>;
    readonly timestamp?: string;
  } = {},
): Event {
  return {
    id: `evt_${type}_${Math.random().toString(36).slice(2)}`,
    runId: options.runId ?? "run-1",
    workflowId: options.workflowId ?? "workflow-1",
    ...(options.stepId === undefined ? {} : { stepId: options.stepId }),
    type,
    timestamp: options.timestamp ?? "2026-01-01T00:00:00.000Z",
    schemaVersion: "v0",
    payload: options.payload ?? {},
  };
}

describe("run-state reducer over the 31-row contract matrix (S2)", () => {
  const matrix = loadContractMatrix();
  const expectedStatus: Readonly<Record<string, RunState["status"]>> = {
    "started-only-no-track": "running",
    "started-only-live-lock": "running",
    "running-track-live": "running",
    "running-track-dead": "running",
    "waiting-track": "running",
    "pending-wait": "waiting",
    "pending-wait-no-track": "waiting",
    completed: "completed",
    blocked: "completed",
    failed: "failed",
    cancelled: "cancelled",
    "cancelled-resumed": "running",
    "failed-retried": "running",
    "wait-earlier-cycle-resumed": "running",
    "dangling-step-no-track": "running",
    "dangling-step-dead-track": "running",
    "bare-cancel-no-track": "running",
    "bare-cancel-live-lock": "running",
    "bare-cancel-dead-track": "running",
    "bare-cancel-waiting-track": "running",
    "bare-cancel-wait-live-lock": "waiting",
    "bare-cancel-wait-no-lock": "waiting",
    "bare-cancel-superseded": "running",
    "cancel-after-resume": "running",
    "step-failed-parked-wait": "waiting",
    "eventless-live-track": "running",
    "running-track-live-dead-lock": "running",
    "dangling-step-dead-track-dead-lock": "running",
    "running-track-dead-live-lock": "running",
    "eventless-terminal-track": "running",
    "bare-cancel-malformed-track": "running",
  };
  it("derives status for every matrix row", () => {
    expect(matrix.rows).toHaveLength(31);
    for (const row of matrix.rows) {
      const state = deriveRunState(contractEvents(row));
      const expected = expectedStatus[row.id];
      expect(expected, `missing expected status for ${row.id}`).toBeDefined();
      expect(state.status, row.id).toBe(expected);
    }
  });
});

function projectFoldBranches(state: RunState): readonly Record<string, unknown>[] {
  return state.branches.map((branch) => ({
    branchId: branch.branchId,
    ...(branch.requestedBranchId === undefined
      ? {}
      : { requestedBranchId: branch.requestedBranchId }),
    ...(branch.parentBranchId === undefined ? {} : { parentBranchId: branch.parentBranchId }),
    status: branch.status,
    workflowId: branch.workflowId,
    latestStepIndex: branch.latestStepIndex,
    ...(branch.latestStepId === undefined ? {} : { latestStepId: branch.latestStepId }),
    ...(branch.message === undefined ? {} : { latestMessage: branch.message }),
    ...(branch.wait === undefined ? {} : { wait: branch.wait }),
    ...(branch.failure === undefined ? {} : { failure: branch.failure }),
    output: branch.output,
  }));
}

function projectSummaryBranches(
  summary: Awaited<ReturnType<typeof listRunSummaries>>[number] | undefined,
  keys: readonly string[],
): readonly Record<string, unknown>[] {
  return (summary?.track?.branches ?? []).map((branch) => {
    const record = branch as unknown as Record<string, unknown>;
    return Object.fromEntries(keys.filter((key) => key in record).map((key) => [key, record[key]]));
  });
}

async function summaryForRun(cwd: string, runDir: string) {
  return (await listRunSummaries({ cwd })).find((summary) => summary.runDir === runDir);
}

describe("INV-2 projection equals fold", () => {
  it("derives branch state from the event trail alone and matches the summary projection", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-inv2-"));
    const waitingStep = step({ id: "branch-wait" })
      .wait({
        id: "approval",
        kind: "input",
        message: "Approve?",
        output: { approved: "boolean" },
      })
      .do(() => done({ approved: true }));
    const quickStep = step({ id: "branch-quick" }).do(() => done({ value: "quick" }));
    const workflow = defineWorkflow<Record<string, never>, Record<string, unknown>>({
      id: "inv2-parallel",
      start() {
        return parallel([waitingStep({}), quickStep({})]);
      },
    });

    const waiting = await runWorkflow({
      workflow,
      input: {},
      runName: "inv2-run",
      cwd,
      scheduler: { workers: 1 },
    });
    expect(waiting.status).toBe("waiting");
    if (waiting.status !== "waiting") throw new Error("expected waiting result");

    const events = await readRunEvents(waiting.runDir);
    const state = deriveRunState(events);
    expect(state.branches.length).toBeGreaterThanOrEqual(2);

    // The summary projection must carry the same projected fields as the fold.
    const summary = await summaryForRun(cwd, waiting.runDir);
    expect(projectSummaryBranches(summary, ALL_BRANCH_FIELDS)).toEqual(projectFoldBranches(state));

    for (const branch of state.branches) {
      await expect(
        stat(join(waiting.runDir, "branches", `${branch.branchId}.json`)),
        branch.branchId,
      ).rejects.toMatchObject({ code: "ENOENT" });
    }
  });

  it("projects a resumed single-continuation run's terminal branch instead of an empty branch list", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-inv2-single-continue-"));
    const waitStep = step({ id: "inv2-single-wait" })
      .wait({
        id: "approval",
        kind: "input",
        message: "Approve single?",
        output: { approved: "boolean" },
      })
      .do(() => done({ approved: true }));
    const workflow = defineWorkflow<Record<string, never>, Record<string, unknown>>({
      id: "inv2-single-workflow",
      start() {
        return waitStep({});
      },
    });

    const waiting = await runWorkflow({
      workflow,
      input: {},
      runName: "inv2-single",
      cwd,
    });
    expect(waiting.status).toBe("waiting");
    if (waiting.status !== "waiting") throw new Error("expected waiting result");
    await writeFile(
      join(waiting.runDir, waiting.wait.artifactPaths.answerFile),
      JSON.stringify({ approved: true }),
      "utf8",
    );
    const continued = await runWorkflow({ workflow, continue: { runDir: waiting.runDir }, cwd });
    expect(continued.status).toBe("success");

    const events = await readRunEvents(waiting.runDir);
    const state = deriveRunState(events);
    const root = state.branches.find((branch) => branch.branchId === "root");
    expect(root?.status).toBe("done");
    expect(root?.wait).toBeUndefined();

    const summary = await summaryForRun(cwd, waiting.runDir);
    expect(summary?.track?.branches).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ branchId: "root", status: "done", output: { approved: true } }),
      ]),
    );
    expect(projectSummaryBranches(summary, ALL_BRANCH_FIELDS)).toEqual(projectFoldBranches(state));
  });

  it("clears wait metadata on done branches after both parallel waits are answered", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-inv2-done-wait-"));
    const firstWait = step({ id: "inv2-first-wait" })
      .wait({
        id: "approval",
        kind: "input",
        message: "Approve first?",
        output: { approved: "boolean" },
      })
      .do(() => done({ branch: "first" }));
    const secondWait = step({ id: "inv2-second-wait" })
      .wait({
        id: "approval",
        kind: "input",
        message: "Approve second?",
        output: { approved: "boolean" },
      })
      .do(() => done({ branch: "second" }));
    const workflow = defineWorkflow<Record<string, never>, Record<string, unknown>>({
      id: "inv2-two-waits",
      start() {
        return parallel([firstWait({}), secondWait({})]);
      },
    });

    const waiting = await runWorkflow({
      workflow,
      input: {},
      runName: "inv2-two-waits",
      cwd,
      scheduler: { workers: 2 },
    });
    expect(waiting.status).toBe("waiting");
    const waitEvents = (await readRunEvents(waiting.runDir)).filter(
      (candidate) => candidate.type === "wait.started",
    );
    expect(waitEvents).toHaveLength(2);
    for (const waitEvent of waitEvents) {
      const artifactPaths = waitEvent.payload.artifactPaths as { readonly answerFile: string };
      await writeFile(
        join(waiting.runDir, artifactPaths.answerFile),
        JSON.stringify({ approved: true }),
        "utf8",
      );
    }

    const continued = await runWorkflow({ workflow, continue: { runDir: waiting.runDir }, cwd });
    expect(continued.status).toBe("success");

    const events = await readRunEvents(waiting.runDir);
    const state = deriveRunState(events);
    const doneBranches = state.branches.filter((branch) => branch.status === "done");
    expect(doneBranches.length).toBeGreaterThanOrEqual(2);
    for (const branch of doneBranches) {
      expect(branch.wait, branch.branchId).toBeUndefined();
    }

    const summary = await summaryForRun(cwd, waiting.runDir);
    const summaryDone = (summary?.track?.branches ?? []).filter(
      (branch) => branch.status === "done",
    );
    expect(summaryDone.length).toBeGreaterThanOrEqual(2);
    for (const branch of summaryDone) {
      expect(branch.wait, branch.branchId).toBeUndefined();
    }
    // Every branch field exposed by the summary must agree with the full fold.
    const comparableKeys = [
      "branchId",
      "status",
      "latestStepId",
      "latestMessage",
      "wait",
      "failure",
      "output",
    ] as const;
    for (const summaryBranch of summary?.track?.branches ?? []) {
      const folded = state.branches.find((branch) => branch.branchId === summaryBranch.branchId);
      if (folded === undefined) continue;
      const projected = projectSummaryBranches(
        { track: { branches: [summaryBranch] } } as never,
        comparableKeys,
      )[0];
      const expected = projectFoldBranches({ ...state, branches: [folded] })[0];
      for (const key of comparableKeys) {
        if (key in (projected ?? {})) {
          expect(projected?.[key], `${summaryBranch.branchId}.${key}`).toEqual(expected?.[key]);
        }
      }
    }
  });
});

const ALL_BRANCH_FIELDS = [
  "branchId",
  "requestedBranchId",
  "parentBranchId",
  "status",
  "workflowId",
  "latestStepIndex",
  "latestStepId",
  "latestMessage",
  "wait",
  "failure",
  "output",
] as const;

describe("INV-3 terminal-shape table", () => {
  const rootCreated = [
    event("workflow.started", { payload: { input: {} } }),
    event("branch.created", {
      payload: {
        branchId: "root",
        branchKey: "0",
        workflowId: "workflow-1",
        source: "start",
        failurePolicy: "fail-fast",
      },
    }),
    event("branch.statusChanged", {
      payload: { branchId: "root", status: "running", latestStepIndex: 0 },
    }),
  ];
  const stepStarted = event("step.started", {
    stepId: "work",
    payload: { branchId: "root" },
  });
  const waitingShape = [
    ...rootCreated,
    stepStarted,
    event("wait.started", {
      stepId: "work",
      payload: {
        branchId: "root",
        waitId: "approve",
        message: "Approve?",
        artifactPaths: {
          requestFile: "steps/0001-work/waits/approve/request.json",
          answerFile: "steps/0001-work/waits/approve/answer.json",
        },
      },
    }),
    event("branch.statusChanged", {
      payload: {
        branchId: "root",
        status: "waiting",
        latestStepIndex: 1,
        latestStepId: "work",
        wait: {
          stepId: "work",
          waitId: "approve",
          message: "Approve?",
          artifactPaths: {
            requestFile: "steps/0001-work/waits/approve/request.json",
            answerFile: "steps/0001-work/waits/approve/answer.json",
          },
        },
      },
    }),
  ];

  it("derives the 8 lifecycle shapes with terminal/classified/lock/branch consistency", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-inv3-"));
    const waitStep = step({ id: "inv3-wait" })
      .wait({
        id: "approval",
        kind: "input",
        message: "Approve?",
        output: { approved: "boolean" },
      })
      .do(() => done({ approved: true }));
    const realWorkflow = defineWorkflow<Record<string, never>, Record<string, unknown>>({
      id: "inv3-single-workflow",
      start() {
        return waitStep({});
      },
    });
    const initial = await runWorkflow({
      workflow: realWorkflow,
      input: {},
      runName: "inv3",
      cwd,
    });
    expect(initial.status).toBe("waiting");
    if (initial.status !== "waiting") throw new Error("expected waiting result");
    await writeFile(
      join(initial.runDir, initial.wait.artifactPaths.answerFile),
      JSON.stringify({ approved: true }),
      "utf8",
    );
    const resumed = await runWorkflow({
      workflow: realWorkflow,
      continue: { runDir: initial.runDir },
      cwd,
    });
    expect(resumed.status).toBe("success");
    if (resumed.status !== "success") throw new Error(resumed.failure.message);

    const liveLock = {
      schemaVersion: 1 as const,
      runId: "run-1",
      pid: process.pid,
      startedAt: "2026-01-01T00:00:00.000Z",
      lastHeartbeatAt: "2026-01-01T00:00:00.000Z",
      nonce: "inv3-lock",
    };

    const table: ReadonlyArray<{
      readonly shape: string;
      readonly events: readonly Event[];
      readonly status: RunState["status"];
      readonly branchStatuses: Readonly<Record<string, string>>;
      readonly classifiedState: Awaited<ReturnType<typeof classifyRunState>>["state"];
      readonly lock: "none" | "live";
    }> = [
      {
        shape: "started",
        events: [event("workflow.started")],
        status: "running",
        branchStatuses: {},
        classifiedState: "stale",
        lock: "none",
      },
      {
        shape: "running",
        events: [...rootCreated, stepStarted],
        status: "running",
        branchStatuses: { root: "running" },
        classifiedState: "active",
        lock: "live",
      },
      {
        shape: "waiting",
        events: waitingShape,
        status: "waiting",
        branchStatuses: { root: "waiting" },
        classifiedState: "waiting",
        lock: "none",
      },
      {
        shape: "waiting->continue->completed (real single-continuation emissions)",
        events: resumed.events,
        status: "completed",
        branchStatuses: { root: "done" },
        classifiedState: "completed",
        lock: "none",
      },
      {
        shape: "completed",
        events: [
          ...rootCreated,
          stepStarted,
          event("step.completed", { stepId: "work", payload: { branchId: "root", output: {} } }),
          event("workflow.completed", { payload: { output: {} } }),
        ],
        status: "completed",
        branchStatuses: { root: "running" },
        classifiedState: "completed",
        lock: "none",
      },
      {
        shape: "failed",
        events: [
          ...rootCreated,
          stepStarted,
          event("step.failed", {
            stepId: "work",
            payload: {
              branchId: "root",
              failure: { code: "step_execution_failed", message: "boom" },
            },
          }),
          event("workflow.failed", {
            payload: { failure: { code: "step_execution_failed", message: "boom" } },
          }),
        ],
        status: "failed",
        branchStatuses: { root: "running" },
        classifiedState: "failed",
        lock: "none",
      },
      {
        shape: "cancelled",
        events: [
          ...rootCreated,
          stepStarted,
          event("workflow.cancelRequested"),
          event("workflow.cancelled"),
        ],
        status: "cancelled",
        branchStatuses: { root: "cancelled" },
        classifiedState: "cancelled",
        lock: "none",
      },
      {
        shape: "completed->resumed->running",
        events: [
          ...rootCreated,
          stepStarted,
          event("workflow.completed", { payload: { output: {} } }),
          event("workflow.resumed"),
          event("step.started", { stepId: "next", payload: { branchId: "root" } }),
        ],
        status: "running",
        branchStatuses: { root: "running" },
        classifiedState: "active",
        lock: "live",
      },
    ];

    expect(table).toHaveLength(8);
    // The real single-continuation row must contain the terminal branch event
    // emitted after the reopen (not a hand-authored synthetic stand-in).
    const resumeIndex = resumed.events.findIndex((entry) => entry.type === "workflow.resumed");
    expect(
      resumed.events
        .slice(resumeIndex + 1)
        .some((entry) => entry.type === "branch.statusChanged" && entry.payload.status === "done"),
    ).toBe(true);
    for (const row of table) {
      const state = deriveRunState(row.events);
      expect(state.status, row.shape).toBe(row.status);
      expect(
        Object.fromEntries(state.branches.map((branch) => [branch.branchId, branch.status])),
        row.shape,
      ).toEqual(row.branchStatuses);
      const classification = await classifyRunState({
        runDir: cwd,
        events: row.events,
        lock: row.lock === "live" ? liveLock : null,
        eventsComplete: true,
      });
      expect(classification.state, `${row.shape} classified`).toBe(row.classifiedState);
      expect(row.lock, `${row.shape} lock`).toMatch(/^(none|live)$/u);
    }
  });
});

describe("INV-1 lock-gated single writer and attempt/branch accounting", () => {
  it("rejects a writer when the run lock is missing or owned by another nonce", async () => {
    const runDir = await mkdtemp(join(tmpdir(), "trailstep-writer-lock-"));
    await expect(
      openRunState({
        runDir,
        runId: "run-1",
        workflowId: "workflow-1",
        owner: { pid: process.pid, lockNonce: "missing" },
      }),
    ).rejects.toThrow(/run lock is not held/i);

    const acquired = await acquireRunLock({ runDir, runId: "run-1" });
    if (acquired.status !== "acquired") {
      throw new Error(`Expected acquired lock, received ${acquired.status}`);
    }
    try {
      await expect(
        openRunState({
          runDir,
          runId: "run-1",
          workflowId: "workflow-1",
          owner: { pid: process.pid, lockNonce: "wrong" },
        }),
      ).rejects.toThrow(/run lock is not held/i);

      const writer = await openRunState({
        runDir,
        runId: "run-1",
        workflowId: "workflow-1",
        owner: { pid: process.pid, lockNonce: acquired.lock.nonce },
      });
      await writer.apply(event("workflow.started", { payload: { input: {} } }));
      await writer.apply(
        event("branch.statusChanged", {
          payload: { branchId: "root", status: "running", latestStepIndex: 0 },
        }),
      );
      const trail = await readRunEvents(runDir);
      expect(trail.map((line) => line.type)).toEqual(["workflow.started", "branch.statusChanged"]);
      expect(writer.snapshot().branches[0]?.branchId).toBe("root");
      expect(writer.snapshot().lockNonce).toBe(acquired.lock.nonce);

      // AS3-1 (partial): a stale writer is detected when the lock nonce no
      // longer matches, even though TOCTOU acquisition remains unprevented.
      await releaseRunLock(runDir, acquired.lock);
      const replacement = await acquireRunLock({ runDir, runId: "run-1" });
      if (replacement.status !== "acquired") {
        throw new Error(`Expected replacement lock, received ${replacement.status}`);
      }
      try {
        await expect(
          writer.apply(event("step.started", { stepId: "stale", payload: { branchId: "root" } })),
        ).rejects.toMatchObject({ failure: { code: "run_state_writer_stale" } });
      } finally {
        await releaseRunLock(runDir, replacement.lock);
      }
    } finally {
      await releaseRunLock(runDir, acquired.lock);
    }
  });

  it("scopes attempt budgets by branch, step and occurrence", () => {
    const state = deriveRunState([
      event("workflow.started"),
      event("step.started", { stepId: "work", payload: { branchId: "branch-a" } }),
      event("step.attemptFailed", {
        stepId: "work",
        payload: {
          branchId: "branch-a",
          failure: { code: "step_execution_failed", message: "first" },
        },
      }),
      event("step.completed", { stepId: "work", payload: { branchId: "branch-a", output: {} } }),
      event("step.started", { stepId: "work", payload: { branchId: "branch-a" } }),
      event("step.started", { stepId: "work", payload: { branchId: "branch-b" } }),
      event("step.attemptFailed", {
        stepId: "work",
        payload: {
          branchId: "branch-b",
          failure: { code: "step_execution_failed", message: "other" },
        },
      }),
    ]);

    expect(attemptBudget(state, { branchId: "branch-a", stepId: "work" })).toMatchObject({
      occurrence: 2,
      failures: 0,
      nextAttempt: 1,
    });
    expect(attemptBudget(state, { branchId: "branch-b", stepId: "work" })).toMatchObject({
      occurrence: 1,
      failures: 1,
      nextAttempt: 2,
    });
  });

  it("distinguishes repeated parallel child step ids by plan path", () => {
    const first = step({ id: "work" }).do(() => done({ which: "one" }))({});
    const second = step({ id: "work" }).do(() => done({ which: "two" }))({});
    const start = parallel([first, second]);
    expect(allocateBranchId(second, ["work-1"])).toBe("work-2");
    expect(branchKeyOf(second, [0, 1])).toBe("0/1");
    const match = matchPlannedBranch(start, "0/1");
    expect(match?.node).toBe(second);
    expect(matchPlannedBranch(start, "0/0")?.node).toBe(first);
    expect(matchPlannedBranch(start, "0/2")).toBeUndefined();
  });

  describe("single fold branch and wait rules (PS-R5)", () => {
    it("finalizes queued, running, and waiting branches as cancelled on workflow.cancelled (HS1-6)", () => {
      const events = [
        event("workflow.started"),
        event("branch.created", {
          payload: {
            branchId: "queued-branch",
            workflowId: "workflow-1",
            source: "start",
            failurePolicy: "fail-fast",
          },
        }),
        event("branch.created", {
          payload: {
            branchId: "running-branch",
            workflowId: "workflow-1",
            source: "start",
            failurePolicy: "fail-fast",
          },
        }),
        event("branch.statusChanged", {
          payload: { branchId: "running-branch", status: "running", latestStepIndex: 0 },
        }),
        event("branch.created", {
          payload: {
            branchId: "waiting-branch",
            workflowId: "workflow-1",
            source: "start",
            failurePolicy: "fail-fast",
          },
        }),
        event("branch.statusChanged", {
          payload: {
            branchId: "waiting-branch",
            status: "waiting",
            latestStepIndex: 1,
            wait: {
              stepId: "ask",
              waitId: "approval",
              message: "Approve?",
              artifactPaths: {
                requestFile: "steps/0001-ask/waits/approval/request.json",
                answerFile: "steps/0001-ask/waits/approval/answer.json",
              },
            },
          },
        }),
        event("workflow.cancelRequested"),
        event("workflow.cancelled"),
      ];

      const state = deriveRunState(events);
      expect(state.status).toBe("cancelled");
      expect(
        Object.fromEntries(state.branches.map((branch) => [branch.branchId, branch.status])),
      ).toEqual({
        "queued-branch": "cancelled",
        "running-branch": "cancelled",
        "waiting-branch": "cancelled",
      });
      for (const branch of state.branches) {
        expect(branch.wait, branch.branchId).toBeUndefined();
      }
    });

    it("folds pendingPostJoin from branch lifecycle events and clears it on false (HS13-3)", () => {
      const created = event("branch.created", {
        payload: {
          branchId: "root",
          workflowId: "workflow-1",
          source: "start",
          failurePolicy: "fail-fast",
        },
      });
      const postJoin = event("branch.statusChanged", {
        payload: {
          branchId: "root",
          status: "split",
          latestStepIndex: 0,
          pendingPostJoin: true,
        },
      });
      const cleared = event("branch.statusChanged", {
        payload: {
          branchId: "root",
          status: "done",
          latestStepIndex: 1,
          pendingPostJoin: false,
        },
      });

      expect(deriveRunState([created, postJoin]).branches[0]?.pendingPostJoin).toBe(true);
      expect(
        deriveRunState([created, postJoin, cleared]).branches[0]?.pendingPostJoin,
      ).toBeUndefined();
    });

    it("keeps legacy unscoped cancellation parity between wait queries and the fold (D3)", () => {
      const branchWait = event("wait.started", {
        stepId: "ask",
        payload: {
          waitId: "approval",
          branchId: "branch-a",
          artifactPaths: {
            requestFile: "steps/0001-ask/waits/approval/request.json",
            answerFile: "steps/0001-ask/waits/approval/answer.json",
          },
        },
      });
      const rootWait = event("wait.started", {
        stepId: "ask",
        payload: { waitId: "approval" },
      });
      const unscopedCancel = event("step.cancelled", { stepId: "ask" });
      const branchCancel = event("step.cancelled", {
        stepId: "ask",
        payload: { branchId: "branch-a" },
      });
      const newWait = event("wait.started", {
        stepId: "ask",
        payload: {
          waitId: "approval",
          branchId: "branch-a",
          artifactPaths: {
            requestFile: "steps/0001-ask/waits/approval/request.json",
            answerFile: "steps/0001-ask/waits/approval/answer.json",
          },
        },
      });

      const ambiguous = [event("workflow.started"), branchWait, unscopedCancel];
      expect(listPendingWaits(ambiguous)).toEqual([]);
      expect(listWaitCancellationAmbiguities(ambiguous)).toEqual([
        { wait: branchWait, cancellation: unscopedCancel },
      ]);
      expect(deriveRunState(ambiguous).pendingWaits).toEqual([]);

      const rootResolved = [rootWait, unscopedCancel];
      expect(listPendingWaits(rootResolved)).toEqual([]);
      expect(deriveRunState(rootResolved).pendingWaits).toEqual([]);

      const branchResolved = [branchWait, unscopedCancel, branchCancel];
      expect(listPendingWaits(branchResolved)).toEqual([]);
      expect(listWaitCancellationAmbiguities(branchResolved)).toEqual([]);
      expect(deriveRunState(branchResolved).pendingWaits).toEqual([]);

      const restarted = [branchWait, unscopedCancel, newWait];
      expect(listPendingWaits(restarted)).toEqual([newWait]);
      expect(listCurrentPendingWaits(restarted)).toEqual([newWait]);
      expect(deriveRunState(restarted).pendingWaits).toEqual([
        expect.objectContaining({ branchId: "branch-a", waitId: "approval" }),
      ]);
    });

    it("keeps branch-wait derivation single-homed in the run-state fold", async () => {
      const here = dirname(fileURLToPath(import.meta.url));
      const waitEventsSource = await readFile(join(here, "../events/wait-events.ts"), "utf8");
      const reducerSource = await readFile(join(here, "reducer.ts"), "utf8");
      const waitStateSource = await readFile(join(here, "wait-state.ts"), "utf8");

      expect(waitEventsSource).not.toContain("scanWaitEvents");
      expect(waitEventsSource).not.toContain("foldedWaitingBranchIds");
      expect(waitEventsSource).not.toContain("branch.statusChanged");
      expect(waitEventsSource).toContain("deriveRunStateFold");
      expect(reducerSource).toContain("foldWaitRecords");
      expect(waitStateSource).toContain("export function foldWaitRecords");
      expect(waitStateSource).not.toContain("function payloadString");
      expect(waitStateSource).toContain("payloadString");
    });
  });

  describe("incremental fold parity across cancellation and reopen (PS-R5 review-fix)", () => {
    const waitPaths = {
      requestFile: "steps/0001-ask/waits/approval/request.json",
      answerFile: "steps/0001-ask/waits/approval/answer.json",
    };

    function cancelReopenEvents(): Event[] {
      return [
        event("workflow.started"),
        event("branch.created", {
          payload: {
            branchId: "queued-branch",
            workflowId: "workflow-1",
            source: "start",
            failurePolicy: "fail-fast",
          },
        }),
        event("branch.created", {
          payload: {
            branchId: "running-branch",
            workflowId: "workflow-1",
            source: "start",
            failurePolicy: "fail-fast",
          },
        }),
        event("branch.statusChanged", {
          payload: { branchId: "running-branch", status: "running", latestStepIndex: 0 },
        }),
        event("branch.created", {
          payload: {
            branchId: "waiting-branch",
            workflowId: "workflow-1",
            source: "start",
            failurePolicy: "fail-fast",
          },
        }),
        event("wait.started", {
          stepId: "ask",
          payload: { branchId: "waiting-branch", waitId: "approval", artifactPaths: waitPaths },
        }),
        event("branch.statusChanged", {
          payload: {
            branchId: "waiting-branch",
            status: "waiting",
            latestStepIndex: 1,
            wait: {
              stepId: "ask",
              waitId: "approval",
              message: "Approve?",
              artifactPaths: waitPaths,
            },
          },
        }),
        event("workflow.cancelRequested"),
        event("workflow.cancelled"),
        event("workflow.resumed"),
      ];
    }

    function sequentialFold(events: readonly Event[], header: RunState) {
      let fold = openRunStateFold(header);
      for (const entry of events) {
        fold = reduceRunState(fold, entry);
      }
      return fold;
    }

    it("keeps sequential reduceRunState equal to deriveRunState across cancel and reopen (B1)", () => {
      const events = cancelReopenEvents();
      const header = emptyRunState({ runId: "run-1", workflowId: "workflow-1" });
      const fullFold = foldRunStateEvents(events, header);
      const fold = sequentialFold(events, header);

      expect(fold).toEqual(fullFold);
      expect(fold.eventCount).toBe(events.length);
      expect(projectRunState(fold)).toEqual(deriveRunState(events, header));

      const cancelledEvents = events.slice(0, 9);
      const cancelledFold = sequentialFold(cancelledEvents, header);
      const cancelled = projectRunState(cancelledFold);
      expect(cancelled).toEqual(deriveRunState(cancelledEvents, header));
      expect(cancelled.status).toBe("cancelled");
      expect(
        Object.fromEntries(cancelled.branches.map((branch) => [branch.branchId, branch.status])),
      ).toEqual({
        "queued-branch": "cancelled",
        "running-branch": "cancelled",
        "waiting-branch": "cancelled",
      });
      for (const branch of cancelled.branches) {
        expect(branch.wait, branch.branchId).toBeUndefined();
      }
      expect(cancelled.pendingWaits).toEqual([]);
      expect(cancelledFold.waitRecords).toHaveLength(1);

      const cancelledViews = deriveRunStateFold(cancelledEvents);
      expect(cancelledViews.state.pendingWaits).toEqual([]);
      expect(cancelledViews.pendingWaitEvents).toEqual([]);
      expect(cancelledViews.currentPendingWaitEvents).toEqual([]);
      expect([...cancelledViews.waitingBranchIds]).toEqual([]);

      const reopened = projectRunState(fold);
      expect(reopened.status).toBe("waiting");
      expect(reopened.pendingWaits).toEqual([
        expect.objectContaining({ branchId: "waiting-branch", waitId: "approval" }),
      ]);
      expect(
        Object.fromEntries(reopened.branches.map((branch) => [branch.branchId, branch.status])),
      ).toEqual({
        "queued-branch": "queued",
        "running-branch": "running",
        "waiting-branch": "waiting",
      });
      expect(
        reopened.branches.find((branch) => branch.branchId === "waiting-branch")?.wait,
      ).toMatchObject({ stepId: "ask", waitId: "approval", message: "Approve?" });
    });

    it("preserves ambiguity metadata, event indices and duplicate waits in sequential folds (B1)", () => {
      const header = emptyRunState({ runId: "run-1", workflowId: "workflow-1" });
      const branchWait = event("wait.started", {
        stepId: "ask",
        payload: { branchId: "branch-a", waitId: "approval", artifactPaths: waitPaths },
      });
      const unscopedCancel = event("step.cancelled", { stepId: "ask" });
      const resumed = event("workflow.resumed");
      const restartedWait = event("wait.started", {
        stepId: "ask",
        payload: { branchId: "branch-a", waitId: "approval", artifactPaths: waitPaths },
      });
      const ambiguousEvents = [
        event("workflow.started"),
        event("branch.created", {
          payload: {
            branchId: "branch-a",
            workflowId: "workflow-1",
            source: "start",
            failurePolicy: "fail-fast",
          },
        }),
        branchWait,
        unscopedCancel,
        resumed,
        restartedWait,
      ];
      const ambiguousFold = sequentialFold(ambiguousEvents, header);
      expect(ambiguousFold).toEqual(foldRunStateEvents(ambiguousEvents, header));
      expect(ambiguousFold.eventCount).toBe(ambiguousEvents.length);
      expect(ambiguousFold.cycleStartIndex).toBe(5);
      expect(ambiguousFold.waitRecords.map((record) => record.eventIndex)).toEqual([2, 5]);
      expect(ambiguousFold.waitRecords[0]?.ambiguousWith).toBe(unscopedCancel);
      expect(projectRunState(ambiguousFold)).toEqual(deriveRunState(ambiguousEvents, header));
      expect(deriveRunStateFold(ambiguousEvents).ambiguities).toEqual([
        { wait: branchWait, cancellation: unscopedCancel },
      ]);
      expect(deriveRunStateFold(ambiguousEvents).currentPendingWaitEvents).toEqual([restartedWait]);
      expect(projectRunState(ambiguousFold).pendingWaits).toEqual([
        expect.objectContaining({ branchId: "branch-a", waitId: "approval" }),
      ]);

      const duplicateWaitEvents = [
        event("workflow.started"),
        event("wait.started", {
          stepId: "ask",
          payload: { branchId: "branch-a", waitId: "approval", artifactPaths: waitPaths },
        }),
        event("wait.started", {
          stepId: "ask",
          payload: { branchId: "branch-a", waitId: "approval", artifactPaths: waitPaths },
        }),
      ];
      const duplicateFold = sequentialFold(duplicateWaitEvents, header);
      expect(duplicateFold).toEqual(foldRunStateEvents(duplicateWaitEvents, header));
      expect(duplicateFold.eventCount).toBe(duplicateWaitEvents.length);
      expect(duplicateFold.waitRecords).toHaveLength(1);
      expect(duplicateFold.waitRecords[0]?.eventIndex).toBe(2);
      expect(projectRunState(duplicateFold)).toEqual(deriveRunState(duplicateWaitEvents, header));
    });

    it("writer apply/snapshot matches deriveRunState and restores the fold across reopen (B1/A1)", async () => {
      const runDir = await mkdtemp(join(tmpdir(), "trailstep-writer-fold-"));
      const acquired = await acquireRunLock({ runDir, runId: "run-1" });
      if (acquired.status !== "acquired") {
        throw new Error(`Expected acquired lock, received ${acquired.status}`);
      }
      try {
        const writer = await openRunState({
          runDir,
          runId: "run-1",
          workflowId: "workflow-1",
          owner: { pid: process.pid, lockNonce: acquired.lock.nonce },
        });
        const header = emptyRunState({
          runId: "run-1",
          workflowId: "workflow-1",
          ownerPid: process.pid,
          lockNonce: acquired.lock.nonce,
        });
        const events = cancelReopenEvents();
        const applied: Event[] = [];
        let cancelledSnapshot: RunState | undefined;
        for (const entry of events) {
          await writer.apply(entry);
          applied.push(entry);
          const snapshot = writer.snapshot();
          expect(snapshot).toEqual(deriveRunState(applied, header));
          if (entry.type === "workflow.cancelled") {
            cancelledSnapshot = snapshot;
          }
        }
        await writer.settle();
        expect(cancelledSnapshot?.status).toBe("cancelled");
        expect(cancelledSnapshot?.pendingWaits).toEqual([]);
        for (const branch of cancelledSnapshot?.branches ?? []) {
          expect(branch.wait, branch.branchId).toBeUndefined();
        }
        const reopened = writer.snapshot();
        expect(reopened.status).toBe("waiting");
        expect(reopened.pendingWaits).toHaveLength(1);
        expect(
          reopened.branches.find((branch) => branch.branchId === "waiting-branch")?.wait,
        ).toMatchObject({ stepId: "ask", waitId: "approval" });

        const reopenEvent = events.at(-1);
        if (reopenEvent === undefined) {
          throw new Error("Expected a workflow.resumed event");
        }
        writer.fold(events.slice(0, 9));
        expect(writer.snapshot()).toEqual(deriveRunState(events.slice(0, 9), header));
        await writer.apply(reopenEvent);
        expect(writer.snapshot()).toEqual(deriveRunState(events, header));
      } finally {
        await releaseRunLock(runDir, acquired.lock);
      }
    });
  });

  it("keeps D5 leniency: an unknown or legacy event type folds without rejecting or terminating", () => {
    const started = event("workflow.started");
    const legacy = {
      ...started,
      id: "evt_legacy",
      type: "legacy.runAnnotation",
      timestamp: "2026-01-01T00:00:01.000Z",
      payload: { legacyField: true },
    } as unknown as Event;

    const state = deriveRunState([started, legacy]);

    expect(state.status).toBe("running");
    expect(state.lastEventId).toBe("evt_legacy");
    expect(state.lastEventTimestamp).toBe("2026-01-01T00:00:01.000Z");
    expect(state.terminalKind).toBeUndefined();
  });

  describe("wait identity with colon-containing branch ids", () => {
    it("keeps the full branch id and clears the branch wait on resolution", () => {
      const branchId = "feature:a:b";
      const artifactPaths = {
        requestFile: "steps/0001-ci/waits/ci-next/request.json",
        answerFile: "steps/0001-ci/waits/ci-next/answer.json",
      };
      const startedFirst = event("wait.started", {
        stepId: "ci",
        payload: {
          branchId,
          waitId: "ci",
          message: "Waiting for CI",
          phaseIndex: 0,
          artifactPaths: {
            requestFile: "steps/0001-ci/waits/ci/request.json",
            answerFile: "steps/0001-ci/waits/ci/answer.json",
          },
        },
      });
      const startedSecond = event("wait.started", {
        stepId: "ci",
        payload: {
          branchId,
          waitId: "ci-next",
          kind: "check",
          message: "Waiting again",
          phaseIndex: 0,
          artifactPaths,
        },
      });
      const waiting = event("branch.statusChanged", {
        payload: {
          branchId,
          status: "waiting",
          latestStepIndex: 1,
          wait: {
            stepId: "ci",
            waitId: "ci-next",
            kind: "check",
            message: "Waiting again",
            artifactPaths,
          },
        },
      });

      const pending = deriveRunState([startedFirst, startedSecond, waiting]);
      expect(pending.pendingWaits).toHaveLength(1);
      expect(pending.pendingWaits[0]).toMatchObject({ branchId, waitId: "ci-next" });
      expect(pending.branches.find((branch) => branch.branchId === branchId)?.wait?.waitId).toBe(
        "ci-next",
      );

      const resolvedEvent = event("wait.satisfied", {
        stepId: "ci",
        payload: { branchId, waitId: "ci-next", phaseIndex: 0, artifactPaths, output: {} },
      });
      const resolved = deriveRunState([startedFirst, startedSecond, waiting, resolvedEvent]);
      expect(resolved.pendingWaits).toEqual([]);
      expect(
        resolved.branches.find((branch) => branch.branchId === branchId)?.wait,
      ).toBeUndefined();
    });
  });
});
