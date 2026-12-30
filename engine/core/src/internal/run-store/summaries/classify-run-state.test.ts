import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import type { Event } from "../../../contracts/events/events.types.js";
import type { EvidenceExecutionState } from "../../../contracts/evidence/evidence.js";
import { initializeRun } from "../../execution/run-workflow/initialization/initialize-run.js";
import type { RunLock } from "../run-lock/run-lock.js";
import { classifyRunState, toPublicWatchRunState, toWatchRunState } from "./classify-run-state.js";

function event(
  type: Event["type"],
  overrides: Partial<Pick<Event, "id" | "stepId" | "payload">> = {},
): Event {
  return {
    id: overrides.id ?? `evt_${type}`,
    runId: "run-1",
    workflowId: "workflow-1",
    ...(overrides.stepId === undefined ? {} : { stepId: overrides.stepId }),
    type,
    timestamp: "2026-01-01T00:00:00.000Z",
    schemaVersion: "v0",
    payload: overrides.payload ?? {},
  };
}

async function runDir(): Promise<string> {
  return await mkdtemp(join(tmpdir(), "trailstep-classify-run-state-"));
}

describe("classifyRunState", () => {
  it("lets a terminal event win and maps each terminal kind", async () => {
    for (const type of ["workflow.completed", "workflow.failed", "workflow.cancelled"] as const) {
      const classification = await classifyRunState({
        runDir: await runDir(),
        events: [event("workflow.started"), event(type)],
        lock: null,
      });
      expect(classification.state).toBe(
        type === "workflow.completed"
          ? "completed"
          : type === "workflow.failed"
            ? "failed"
            : "cancelled",
      );
      expect(classification.diagnostics).toEqual([]);
      expect(classification.startedEventId).toBe("evt_workflow.started");
    }
  });

  it("derives waiting from a pending wait with no live lock", async () => {
    const classification = await classifyRunState({
      runDir: await runDir(),
      events: [
        event("workflow.started"),
        event("wait.started", { stepId: "approval", payload: { waitId: "w1" } }),
      ],
      lock: null,
      pidIsAlive: () => false,
    });

    expect(classification.state).toBe("waiting");
    expect(classification.pendingWaits).toHaveLength(1);
    expect(classification.diagnostics).toEqual([]);
    expect(toWatchRunState(classification)).toBe("waiting");
  });

  it("does not expose a branch wait as pending after a legacy unscoped cancellation", async () => {
    const branchWait = event("wait.started", {
      stepId: "approval",
      payload: { waitId: "w1", branchId: "branch-a" },
    });
    const classification = await classifyRunState({
      runDir: await runDir(),
      events: [
        event("workflow.started"),
        branchWait,
        event("step.cancelled", { stepId: "approval" }),
      ],
      lock: null,
      pidIsAlive: () => false,
    });

    // The legacy cancellation cannot be attributed to branch-a, so the wait is
    // neither answerable nor allowed to make this crashed run look waiting.
    expect(classification.pendingWaits).toEqual([]);
    expect(classification.state).toBe("stale");
    expect(toWatchRunState(classification)).toBe("crashed");
  });

  it("derives waiting from a waiting branch status even with no live owner", async () => {
    const classification = await classifyRunState({
      runDir: await runDir(),
      events: [
        event("workflow.started"),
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
          payload: { branchId: "root", status: "waiting", latestStepIndex: 0 },
        }),
      ],
      lock: null,
      pidIsAlive: () => false,
    });

    expect(classification.state).toBe("waiting");
    expect(classification.diagnostics).toEqual([]);
  });

  it("maps a non-terminal trail with no live lock to stale + stale-owner", async () => {
    const classification = await classifyRunState({
      runDir: await runDir(),
      events: [event("workflow.started"), event("step.started", { stepId: "work" })],
      lock: null,
      pidIsAlive: () => false,
    });

    expect(classification.state).toBe("stale");
    expect(classification.diagnostics.map((diagnostic) => diagnostic.code)).toEqual([
      "stale-owner",
    ]);
    expect(toWatchRunState(classification)).toBe("crashed");
    expect(toPublicWatchRunState(classification)).toBe("crashed");
  });

  it("maps an empty trail + no live lock to stale, never active", async () => {
    const classification = await classifyRunState({
      runDir: await runDir(),
      events: [],
      lock: null,
    });

    expect(classification.state).toBe("stale");
    expect(classification.state).not.toBe("active");
    expect(classification.diagnostics.map((diagnostic) => diagnostic.code)).toContain(
      "stale-owner",
    );
    expect(toWatchRunState(classification)).toBe("crashed");
    expect(toPublicWatchRunState(classification)).toBe("crashed");
  });

  it("classifies a freshly created staged run with a live lock as active, not unknown", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-classify-fresh-run-"));
    const initialized = await initializeRun({
      workflow: {
        id: "fresh-run-classification",
        start() {
          throw new Error("not used");
        },
      },
      input: {},
      runName: "fresh-run",
      cwd,
    });

    const classification = await classifyRunState({
      runDir: initialized.runDir,
      events: initialized.previousEvents,
      lock: {
        schemaVersion: 1,
        runId: initialized.runId,
        pid: process.pid,
        startedAt: "2026-01-01T00:00:00.000Z",
        lastHeartbeatAt: "2026-01-01T00:00:00.000Z",
        nonce: "fresh-run-nonce",
      },
    });

    expect(classification.state).toBe("active");
    expect(classification.trackStatus).toBe("running");
    expect(classification.ownerPid).toBe(process.pid);
    expect(classification.workflowId).toBe("fresh-run-classification");
    expect(classification.diagnostics).toEqual([]);
    expect(toWatchRunState(classification)).toBe("in-progress");
  });

  it("maps cancelRequested without a terminal event by state, never to cancelled", async () => {
    const liveLock: RunLock = {
      schemaVersion: 1,
      runId: "run-1",
      pid: 42,
      startedAt: "2026-01-01T00:00:00.000Z",
      lastHeartbeatAt: "2026-01-01T00:00:00.000Z",
      nonce: "nonce",
    };
    const cancel = event("workflow.cancelRequested");
    const started = event("workflow.started");
    const wait = event("wait.started", { stepId: "approval", payload: { waitId: "w1" } });
    const waitingBranch = [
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
        payload: { branchId: "root", status: "waiting", latestStepIndex: 0 },
      }),
    ];
    const deadLock: RunLock = {
      ...liveLock,
      pid: 4242,
      nonce: "dead-nonce",
    };

    const rows: readonly {
      readonly name: string;
      readonly events: readonly Event[];
      readonly lock?: RunLock | null;
      readonly pidIsAlive?: (pid: number) => boolean;
      readonly eventsComplete?: boolean;
      readonly state: EvidenceExecutionState;
      readonly diagnosticCodes: readonly string[];
      readonly trapMessage?: boolean;
    }[] = [
      {
        name: "no live lock and a non-empty trail is stale with the cancellation diagnostic",
        events: [started, cancel],
        lock: null,
        state: "stale",
        diagnosticCodes: ["stale-owner", "cancellation-pending"],
      },
      {
        name: "a live lock stays active and names the pending cancellation",
        events: [started, cancel],
        lock: liveLock,
        pidIsAlive: () => true,
        state: "active",
        diagnosticCodes: ["cancellation-pending"],
      },
      {
        name: "a live lock outranks a pending wait, which must not be answerable",
        events: [started, wait, cancel],
        lock: liveLock,
        pidIsAlive: () => true,
        state: "active",
        diagnosticCodes: ["cancellation-pending"],
      },
      {
        name: "a waiting branch with no live owner is an unanswerable cancellation trap",
        events: [started, ...waitingBranch, cancel],
        lock: null,
        pidIsAlive: () => false,
        state: "unknown",
        diagnosticCodes: ["cancellation-pending"],
        trapMessage: true,
      },
      {
        name: "a pending wait with no live owner is an unanswerable cancellation trap",
        events: [started, wait, cancel],
        lock: null,
        state: "unknown",
        diagnosticCodes: ["cancellation-pending"],
        trapMessage: true,
      },
      {
        name: "a terminal cancellation wins with no cancellation diagnostic",
        events: [started, cancel, event("workflow.cancelled")],
        lock: null,
        state: "cancelled",
        diagnosticCodes: [],
      },
      {
        name: "a terminal event after a cancel request still wins",
        events: [started, cancel, event("workflow.completed")],
        lock: null,
        state: "completed",
        diagnosticCodes: [],
      },
      {
        name: "an incomplete scan keeps budget-exceeded and appends the cancellation",
        events: [started, cancel],
        lock: null,
        eventsComplete: false,
        state: "unknown",
        diagnosticCodes: ["budget-exceeded", "cancellation-pending"],
      },
      {
        name: "a cancellation in a superseded cycle is ignored",
        events: [started, cancel, event("workflow.resumed"), event("step.started")],
        lock: null,
        pidIsAlive: () => true,
        state: "stale",
        diagnosticCodes: ["stale-owner"],
      },
      {
        name: "a dead lock is not a live owner",
        events: [started, cancel],
        lock: deadLock,
        pidIsAlive: () => false,
        state: "stale",
        diagnosticCodes: ["stale-owner", "cancellation-pending"],
      },
    ];

    for (const row of rows) {
      const classification = await classifyRunState({
        runDir: await runDir(),
        events: row.events,
        ...(row.lock === undefined ? {} : { lock: row.lock }),
        ...(row.pidIsAlive === undefined ? {} : { pidIsAlive: row.pidIsAlive }),
        ...(row.eventsComplete === undefined ? {} : { eventsComplete: row.eventsComplete }),
      });

      expect(classification.state, row.name).toBe(row.state);
      expect(
        classification.diagnostics.map((diagnostic) => diagnostic.code),
        row.name,
      ).toEqual(row.diagnosticCodes);
      if (row.trapMessage === true) {
        expect(classification.diagnostics, row.name).toHaveLength(1);
        expect(classification.diagnostics[0]?.message, row.name).toContain(
          "answering a wait or continuing would discard the request",
        );
        // The classifier is shared by MCP and CLI; its guidance must not name a
        // CLI-only command (MCP has no cancel tool).
        expect(classification.diagnostics[0]?.message, row.name).toContain(
          "Finish the cancellation (cancel) or deliberately discard it (continue).",
        );
        expect(classification.diagnostics[0]?.message, row.name).not.toContain("trailstep");
      }
    }
  });

  it("classifies a branch-event trail from the fold and ignores a stray track snapshot", async () => {
    const dir = await runDir();
    await writeFile(
      join(dir, "track.json"),
      JSON.stringify({ runId: "run-1", status: "waiting" }),
      "utf8",
    );
    const branchTrail: readonly Event[] = [
      event("workflow.started"),
      event("branch.created", {
        payload: {
          branchId: "root",
          workflowId: "workflow-1",
          source: "start",
          failurePolicy: "fail-fast",
        },
      }),
      event("workflow.completed", { payload: { output: {} } }),
    ];

    const completed = await classifyRunState({ runDir: dir, events: branchTrail });
    expect(completed.state).toBe("completed");
    expect(completed.trackStatus).toBe("completed");

    const stale = await classifyRunState({
      runDir: dir,
      events: [event("workflow.started"), branchTrail[1] as Event, event("step.started")],
      lock: null,
      pidIsAlive: () => false,
    });
    expect(stale.state).toBe("stale");
    expect(stale.trackStatus).toBe("running");
    expect(stale.diagnostics.map((diagnostic) => diagnostic.code)).toEqual(["stale-owner"]);
    expect(stale.diagnostics[0]?.message).not.toContain("track");
  });

  it("reopens a cancelled run when workflow.resumed follows the cancel request", async () => {
    const classification = await classifyRunState({
      runDir: await runDir(),
      events: [
        event("workflow.started"),
        event("workflow.cancelRequested"),
        event("workflow.resumed"),
        event("step.started", { stepId: "work" }),
      ],
      lock: {
        schemaVersion: 1,
        runId: "run-1",
        pid: 42,
        startedAt: "2026-01-01T00:00:00.000Z",
        lastHeartbeatAt: "2026-01-01T00:00:00.000Z",
        nonce: "nonce",
      },
      pidIsAlive: () => true,
    });

    expect(classification.state).toBe("active");
    expect(classification.diagnostics).toEqual([]);
    expect(toWatchRunState(classification)).toBe("in-progress");
  });

  it("ignores a cancelled terminal event from a superseded cycle", async () => {
    const classification = await classifyRunState({
      runDir: await runDir(),
      events: [
        event("workflow.started"),
        event("workflow.cancelRequested"),
        event("workflow.cancelled"),
        event("workflow.resumed"),
        event("step.started", { stepId: "work" }),
      ],
      lock: {
        schemaVersion: 1,
        runId: "run-1",
        pid: 42,
        startedAt: "2026-01-01T00:00:00.000Z",
        lastHeartbeatAt: "2026-01-01T00:00:00.000Z",
        nonce: "nonce",
      },
      pidIsAlive: () => true,
    });

    expect(classification.state).toBe("active");
    expect(classification.terminalEvent).toBeUndefined();
  });

  it("keeps a new request after a resume active with the cancellation diagnostic", async () => {
    const classification = await classifyRunState({
      runDir: await runDir(),
      events: [
        event("workflow.started"),
        event("workflow.cancelRequested"),
        event("workflow.resumed"),
        event("step.started", { stepId: "work" }),
        event("workflow.cancelRequested"),
      ],
      lock: {
        schemaVersion: 1,
        runId: "run-1",
        pid: 42,
        startedAt: "2026-01-01T00:00:00.000Z",
        lastHeartbeatAt: "2026-01-01T00:00:00.000Z",
        nonce: "nonce",
      },
      pidIsAlive: () => true,
    });

    expect(classification.state).toBe("active");
    expect(classification.terminalEvent).toBeUndefined();
    expect(classification.diagnostics.map((diagnostic) => diagnostic.code)).toEqual([
      "cancellation-pending",
    ]);
  });

  it("lets a terminal event after a cancel request win", async () => {
    const classification = await classifyRunState({
      runDir: await runDir(),
      events: [
        event("workflow.started"),
        event("workflow.cancelRequested"),
        event("workflow.completed"),
      ],
      lock: null,
    });

    expect(classification.state).toBe("completed");
    expect(classification.terminalEvent?.type).toBe("workflow.completed");
    expect(classification.diagnostics).toEqual([]);
  });

  it("does not claim active or stale when the bounded scan is incomplete", async () => {
    const classification = await classifyRunState({
      runDir: await runDir(),
      events: [event("workflow.started")],
      lock: null,
      eventsComplete: false,
      pidIsAlive: () => false,
    });

    expect(classification.state).toBe("unknown");
    expect(classification.diagnostics.map((diagnostic) => diagnostic.code)).toContain(
      "budget-exceeded",
    );
  });

  it("uses a live lock with an empty trail as active and maps it to started", async () => {
    const classification = await classifyRunState({
      runDir: await runDir(),
      events: [],
      lock: {
        schemaVersion: 1,
        runId: "run-1",
        pid: 42,
        startedAt: "2026-01-01T00:00:00.000Z",
        lastHeartbeatAt: "2026-01-01T00:00:00.000Z",
        nonce: "nonce",
      },
      pidIsAlive: () => true,
    });

    expect(classification.state).toBe("active");
    expect(toWatchRunState(classification)).toBe("started");
  });

  it("lets a live lock outrank a non-terminal trail", async () => {
    const liveLock = {
      schemaVersion: 1 as const,
      runId: "run-1",
      pid: 42,
      startedAt: "2026-01-01T00:00:00.000Z",
      lastHeartbeatAt: "2026-01-01T00:00:00.000Z",
      nonce: "nonce",
    };
    const eventSets: readonly (readonly Event[])[] = [
      [],
      [event("workflow.started")],
      [event("workflow.started"), event("step.started", { stepId: "work" })],
    ];

    for (const events of eventSets) {
      const classification = await classifyRunState({
        runDir: await runDir(),
        events,
        lock: liveLock,
        pidIsAlive: () => true,
      });

      expect(classification.state).toBe("active");
      expect(classification.diagnostics).toEqual([]);
      expect(toWatchRunState(classification)).toBe(events.length === 0 ? "started" : "in-progress");
    }
  });

  it("keeps an empty trail stale when there is no live lock", async () => {
    const classification = await classifyRunState({
      runDir: await runDir(),
      events: [],
      lock: null,
    });

    expect(classification.state).toBe("stale");
    expect(classification.diagnostics.map((diagnostic) => diagnostic.code)).toContain(
      "stale-owner",
    );
  });

  it("keeps a non-terminal trail stale and crashed when there is no live lock", async () => {
    const classification = await classifyRunState({
      runDir: await runDir(),
      events: [event("workflow.started")],
      lock: null,
      pidIsAlive: () => false,
    });

    expect(classification.state).toBe("stale");
    expect(toWatchRunState(classification)).toBe("crashed");
  });

  it("keeps a trail with no branch events stale when there is no live lock", async () => {
    const classification = await classifyRunState({
      runDir: await runDir(),
      events: [event("workflow.started"), event("step.started", { stepId: "work" })],
      lock: null,
      pidIsAlive: () => false,
    });

    expect(classification.state).toBe("stale");
    expect(classification.diagnostics.map((diagnostic) => diagnostic.code)).toEqual([
      "stale-owner",
    ]);
  });

  it("classifies an incomplete scan with a live lock as active and keeps the budget diagnostic", async () => {
    const liveLock: RunLock = {
      schemaVersion: 1,
      runId: "run-1",
      pid: 42,
      startedAt: "2026-01-01T00:00:00.000Z",
      lastHeartbeatAt: "2026-01-01T00:00:00.000Z",
      nonce: "nonce",
    };

    const withEvents = await classifyRunState({
      runDir: await runDir(),
      events: [event("workflow.started"), event("step.started", { stepId: "work" })],
      lock: liveLock,
      pidIsAlive: () => true,
      eventsComplete: false,
    });
    expect(withEvents.state).toBe("active");
    expect(withEvents.diagnostics.map((diagnostic) => diagnostic.code)).toEqual([
      "budget-exceeded",
    ]);
    expect(toWatchRunState(withEvents)).toBe("in-progress");

    const eventless = await classifyRunState({
      runDir: await runDir(),
      events: [],
      lock: liveLock,
      pidIsAlive: () => true,
      eventsComplete: false,
    });
    expect(eventless.state).toBe("active");
    expect(toWatchRunState(eventless)).toBe("started");

    const cancelled = await classifyRunState({
      runDir: await runDir(),
      events: [event("workflow.started"), event("workflow.cancelRequested")],
      lock: liveLock,
      pidIsAlive: () => true,
      eventsComplete: false,
    });
    expect(cancelled.state).toBe("active");
    expect(cancelled.diagnostics.map((diagnostic) => diagnostic.code)).toEqual([
      "budget-exceeded",
      "cancellation-pending",
    ]);
  });

  it("lets a current-cycle terminal event win over an incomplete scan", async () => {
    const classification = await classifyRunState({
      runDir: await runDir(),
      events: [event("workflow.started"), event("workflow.completed")],
      lock: null,
      eventsComplete: false,
    });

    expect(classification.state).toBe("completed");
    expect(classification.diagnostics).toEqual([]);
  });

  it("derives root workflow id from startedEvent or the root branch, never child or last events", async () => {
    const started = event("workflow.started");
    const childStep: Event = { ...event("step.completed"), workflowId: "child-workflow" };

    const fromStarted = await classifyRunState({
      runDir: await runDir(),
      events: [started, childStep],
      lock: null,
    });
    expect(fromStarted.workflowId).toBe("workflow-1");

    const fromStartedSeam = await classifyRunState({
      runDir: await runDir(),
      events: [childStep],
      startedEvent: started,
      lock: null,
    });
    expect(fromStartedSeam.workflowId).toBe("workflow-1");

    const childTerminal: Event = { ...event("workflow.completed"), workflowId: "child-workflow" };
    const withoutRoot = await classifyRunState({
      runDir: await runDir(),
      events: [childTerminal],
      lock: null,
    });
    expect(withoutRoot.workflowId).toBeUndefined();

    const rootBranch = event("branch.created", {
      payload: {
        branchId: "root",
        workflowId: "root-branch-workflow",
        source: "start",
        failurePolicy: "fail-fast",
      },
    });
    const childBranch: Event = {
      ...event("branch.created", {
        payload: {
          branchId: "child-branch",
          parentBranchId: "root",
          workflowId: "child-branch-workflow",
          source: "split root",
          failurePolicy: "fail-fast",
        },
      }),
      workflowId: "child-envelope-workflow",
    };
    const fromRootBranch = await classifyRunState({
      runDir: await runDir(),
      events: [rootBranch, childBranch],
      lock: null,
    });
    expect(fromRootBranch.workflowId).toBe("root-branch-workflow");
  });
});
