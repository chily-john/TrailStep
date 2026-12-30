import { chmod, mkdir, mkdtemp, symlink, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";
import {
  event,
  makeRunsRoot,
  project,
  writeArchive,
  writeRun,
} from "../../../../test/fixtures/evidence-fixtures.js";
import { defineWorkflow, done, parallel, step } from "../../../api/authoring.js";
import type { Event } from "../../../contracts/events/events.types.js";
import { classifyRunState, readRunEvents, runWorkflow } from "../../../index.js";
import { retrieveEvidence } from "../retrieve/retrieve.js";
import { inspectRunEvidence } from "./inspect.js";

describe("bounded evidence query", () => {
  it("pins the query projector revision", async () => {
    const runsRoot = await makeRunsRoot();
    await writeRun(runsRoot, "revision-run", [event("workflow.started")]);

    const inspected = await inspectRunEvidence({ runsRoot, project, runId: "revision-run" });

    expect(inspected.status).toBe("found");
    expect(inspected.evidence?.projectorRevision).toBe("6");
  });

  it("does not report a wait cancelled by step.cancelled as pending", async () => {
    const runsRoot = await makeRunsRoot();
    await writeRun(runsRoot, "cancelled-wait-run", [
      event("workflow.started"),
      event("step.started", { id: "cancelled-wait-step", stepId: "ask" }),
      event("wait.started", {
        id: "cancelled-wait-start",
        stepId: "ask",
        payload: { waitId: "wait-approval", branchId: "root" },
      }),
      event("step.cancelled", { id: "cancelled-wait-cancel", stepId: "ask" }),
    ]);

    const inspected = await inspectRunEvidence({
      runsRoot,
      project,
      runId: "cancelled-wait-run",
    });
    expect(inspected.status).toBe("found");
    expect(inspected.pendingWaits).toEqual([]);
    expect(inspected.evidence?.execution.state).toBe("stale");
    expect(
      inspected.evidence?.execution.diagnostics.map((diagnostic) => diagnostic.code),
    ).toContain("stale-owner");
    expect(inspected.cycles?.[0]?.pendingWaitCount).toBe(0);
  });

  it("matches the full classifier for a cross-cycle sibling wait after a parallel continue (HS3-1)", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-inspect-hs31-"));
    const runsRoot = join(cwd, "runs");
    const makeWaitingStep = (id: string) =>
      step({ id })
        .wait({
          id: "approval",
          kind: "input",
          message: `Approve ${id}?`,
          output: { approved: "boolean" },
        })
        .do(() => done({ approved: true }));
    const workflow = defineWorkflow<Record<string, never>, Record<string, unknown>>({
      id: "hs31-parallel-waits",
      start() {
        return parallel([makeWaitingStep("hs31-a")({}), makeWaitingStep("hs31-b")({})]);
      },
    });
    const waiting = await runWorkflow({
      workflow,
      input: {},
      runName: "hs31-run",
      cwd,
      runsRoot,
      scheduler: { workers: 2 },
    });
    expect(waiting.status).toBe("waiting");
    if (waiting.status !== "waiting") {
      throw new Error("expected both parallel branches to park on waits");
    }
    const started = waiting.events.filter((entry) => entry.type === "wait.started");
    expect(started).toHaveLength(2);
    const answered = started[0];
    if (answered === undefined) {
      throw new Error("expected a wait.started event");
    }
    const answerFile = (answered.payload.artifactPaths as { readonly answerFile?: string })
      .answerFile;
    if (answerFile === undefined) {
      throw new Error("expected a wait answer artifact path");
    }
    await writeFile(
      join(waiting.runDir, ...answerFile.split("/")),
      `${JSON.stringify({ approved: true })}
`,
      "utf8",
    );

    const continued = await runWorkflow({
      workflow,
      continue: { runDir: waiting.runDir },
      cwd,
      runsRoot,
      scheduler: { workers: 2 },
    });
    expect(continued.status).toBe("waiting");
    const allEvents = await readRunEvents(waiting.runDir);
    const full = await classifyRunState({
      runDir: waiting.runDir,
      events: allEvents,
      lock: null,
      pidIsAlive: () => false,
    });
    expect(full.state).toBe("waiting");
    expect(full.pendingWaits).toHaveLength(1);

    const inspected = await inspectRunEvidence({
      runsRoot,
      project,
      runId: waiting.runId,
    });
    expect(inspected.status).toBe("found");
    expect(inspected.evidence?.execution.state).toBe(full.state);
    expect(inspected.pendingWaits).toHaveLength(full.pendingWaits.length);
    expect(inspected.trackStatus).toBe(full.trackStatus);
  });

  it("classifies a non-terminal trail with no live lock as stale with complete coverage", async () => {
    const runsRoot = await makeRunsRoot();
    await writeRun(runsRoot, "absent-track-run", [event("workflow.started")]);

    const inspected = await inspectRunEvidence({
      runsRoot,
      project,
      runId: "absent-track-run",
    });
    expect(inspected.evidence?.execution.state).toBe("stale");
    expect(
      inspected.evidence?.execution.diagnostics.map((diagnostic) => diagnostic.code),
    ).toContain("stale-owner");
    // Known absence is fully observed even though the state is stale.
    expect(inspected.evidence?.execution.coverage).toBe("complete");
  });

  it("treats a provably absent track as complete known absence with a live lock", async () => {
    const runsRoot = await makeRunsRoot();
    await writeRun(runsRoot, "absent-track-live-lock-run", [event("workflow.started")], {
      artifacts: {
        "run.lock": JSON.stringify({
          schemaVersion: 1,
          runId: "absent-track-live-lock-run",
          pid: process.pid,
          startedAt: "2026-01-01T00:00:00.000Z",
          lastHeartbeatAt: "2026-01-01T00:00:00.000Z",
          nonce: "live-lock-nonce",
        }),
      },
    });

    const inspected = await inspectRunEvidence({
      runsRoot,
      project,
      runId: "absent-track-live-lock-run",
    });
    expect(inspected.evidence?.execution.state).toBe("active");
    expect(inspected.evidence?.execution.coverage).toBe("complete");
  });

  it("ignores a terminal track when the trail has no terminal event", async () => {
    const runsRoot = await makeRunsRoot();
    await writeRun(runsRoot, "terminal-track-no-event-run", [event("workflow.started")], {
      track: { runId: "terminal-track-no-event-run", status: "completed", ownerPid: 2_147_483_647 },
    });

    const inspected = await inspectRunEvidence({
      runsRoot,
      project,
      runId: "terminal-track-no-event-run",
    });
    // The track snapshot is never read; the non-empty trail with no live lock
    // is stale, and coverage is complete because the trail and lock were read.
    expect(inspected.evidence?.execution.state).toBe("stale");
    expect(inspected.evidence?.execution.coverage).toBe("complete");
    expect(
      inspected.evidence?.execution.diagnostics.map((diagnostic) => diagnostic.code),
    ).toContain("stale-owner");
  });

  it("keeps coverage unknown when the event trail is unavailable", async () => {
    const runsRoot = await makeRunsRoot();
    const runDir = join(runsRoot, "no-events-run");
    await mkdir(runDir, { recursive: true });
    await writeFile(
      join(runDir, "track.json"),
      `${JSON.stringify({ status: "running", ownerPid: process.pid })}\n`,
      "utf8",
    );

    const inspected = await inspectRunEvidence({ runsRoot, project, runId: "no-events-run" });
    expect(inspected.status).toBe("found");
    expect(inspected.evidence?.execution.coverage).toBe("unknown");
  });

  it("keeps coverage partial when the query is aborted", async () => {
    const runsRoot = await makeRunsRoot();
    await writeRun(runsRoot, "aborted-inspect-run", [event("workflow.started")]);

    const inspected = await inspectRunEvidence({
      runsRoot,
      project,
      runId: "aborted-inspect-run",
      signal: AbortSignal.abort(),
    });
    expect(inspected.status).toBe("found");
    expect(inspected.evidence?.execution.coverage).toBe("partial");
    expect(
      inspected.evidence?.execution.diagnostics.map((diagnostic) => diagnostic.code),
    ).toContain("budget-exceeded");
  });

  it("keeps coverage partial when the pending-wait projection is capped", async () => {
    const runsRoot = await makeRunsRoot();
    const events: Event[] = [event("workflow.started")];
    for (let index = 0; index < 33; index += 1) {
      events.push(
        event("wait.started", {
          stepId: "approval",
          payload: { waitId: `wait-${index}`, branchId: "root" },
        }),
      );
    }
    await writeRun(runsRoot, "many-waits-run", events);

    const inspected = await inspectRunEvidence({ runsRoot, project, runId: "many-waits-run" });
    expect(inspected.evidence?.execution.state).toBe("waiting");
    expect(inspected.evidence?.execution.coverage).toBe("partial");
    expect(
      inspected.evidence?.execution.diagnostics.map((diagnostic) => diagnostic.code),
    ).toContain("budget-exceeded");
  });

  it("classifies a partial hot scan with a live lock as active while keeping coverage partial", async () => {
    const runsRoot = await makeRunsRoot();
    const events: Event[] = [event("workflow.started")];
    for (let index = 0; index < 200; index += 1) {
      events.push(
        event("step.progress", {
          payload: { message: `progress ${index}`, body: "x".repeat(1024) },
        }),
      );
    }
    await writeRun(runsRoot, "partial-live-lock-run", events, {
      artifacts: {
        "run.lock": JSON.stringify({
          schemaVersion: 1,
          runId: "partial-live-lock-run",
          pid: process.pid,
          startedAt: "2026-01-01T00:00:00.000Z",
          lastHeartbeatAt: "2026-01-01T00:00:00.000Z",
          nonce: "partial-live-lock-nonce",
        }),
      },
    });

    const inspected = await inspectRunEvidence({
      runsRoot,
      project,
      runId: "partial-live-lock-run",
      limits: { maxEventBytesPerRun: 4096, deadlineMs: 10_000 },
    });
    expect(inspected.status).toBe("found");
    expect(inspected.evidence?.execution.state).toBe("active");
    expect(inspected.evidence?.execution.coverage).toBe("partial");
    expect(
      inspected.evidence?.execution.diagnostics.map((diagnostic) => diagnostic.code),
    ).toContain("budget-exceeded");
  });

  it("keeps a partial hot scan with no live lock unknown", async () => {
    const runsRoot = await makeRunsRoot();
    const events: Event[] = [event("workflow.started")];
    for (let index = 0; index < 200; index += 1) {
      events.push(
        event("step.progress", {
          payload: { message: `progress ${index}`, body: "x".repeat(1024) },
        }),
      );
    }
    await writeRun(runsRoot, "partial-no-lock-run", events);

    const inspected = await inspectRunEvidence({
      runsRoot,
      project,
      runId: "partial-no-lock-run",
      limits: { maxEventBytesPerRun: 4096, deadlineMs: 10_000 },
    });
    expect(inspected.status).toBe("found");
    expect(inspected.evidence?.execution.state).toBe("unknown");
    expect(inspected.evidence?.execution.coverage).toBe("partial");
  });

  it("derives archived coverage from the archive read, not from state diagnostics", async () => {
    const runsRoot = await makeRunsRoot();
    await writeArchive(
      runsRoot,
      "archived-cancel-run",
      { schemaVersion: 2, payloadFormat: "tar.gz", runId: "archived-cancel-run" },
      Buffer.from("payload"),
    );
    const archivedEvents = [
      event("workflow.started", { id: "archived-started" }),
      event("workflow.cancelRequested", { id: "archived-cancel" }),
    ];

    const inspected = await inspectRunEvidence({
      runsRoot,
      project,
      runId: "archived-cancel-run",
      archive: {
        readArchivedRunEvents: async ({ runId }) => ({
          status: "ok",
          runId,
          events: archivedEvents,
          coverage: "complete",
          diagnostics: [],
        }),
        readArchivedArtifact: async () => {
          throw new Error("not used");
        },
      },
    });
    expect(inspected.evidence?.execution.storage).toBe("archived");
    expect(
      inspected.evidence?.execution.diagnostics.map((diagnostic) => diagnostic.code),
    ).toContain("cancellation-pending");
    expect(inspected.evidence?.execution.coverage).toBe("complete");
  });

  it("keeps archived coverage partial when the archive read was truncated", async () => {
    const runsRoot = await makeRunsRoot();
    await writeArchive(
      runsRoot,
      "archived-partial-run",
      { schemaVersion: 2, payloadFormat: "tar.gz", runId: "archived-partial-run" },
      Buffer.from("payload"),
    );

    const inspected = await inspectRunEvidence({
      runsRoot,
      project,
      runId: "archived-partial-run",
      archive: {
        readArchivedRunEvents: async ({ runId }) => ({
          status: "ok",
          runId,
          events: [event("workflow.started")],
          coverage: "partial",
          diagnostics: [
            { code: "budget-exceeded", message: "The archive event budget was exceeded." },
          ],
        }),
        readArchivedArtifact: async () => {
          throw new Error("not used");
        },
      },
    });
    expect(inspected.evidence?.execution.coverage).toBe("partial");
    expect(inspected.evidence?.execution.state).toBe("unknown");
  });

  it("maps cancelRequested without a terminal event by state and adds cancellation-pending", async () => {
    const runsRoot = await makeRunsRoot();
    await writeRun(runsRoot, "cancelled-run", [
      event("workflow.started"),
      event("workflow.cancelRequested", { id: "cancel-request" }),
    ]);

    const inspected = await inspectRunEvidence({
      runsRoot,
      project,
      runId: "cancelled-run",
    });
    expect(inspected.evidence?.execution.state).toBe("stale");
    expect(
      inspected.evidence?.execution.diagnostics.map((diagnostic) => diagnostic.code),
    ).toContain("cancellation-pending");
    expect(inspected.cycles?.[0]?.cancelRequestedEventId).toBe("cancel-request");
  });

  it("keeps historical lifecycle cycles visible while classifying the current cycle", async () => {
    const runsRoot = await makeRunsRoot();
    await writeRun(
      runsRoot,
      "resumed-cycle-run",
      [
        event("workflow.started", { id: "resumed-started" }),
        event("wait.started", {
          id: "old-wait",
          stepId: "approval",
          payload: { waitId: "approve", branchId: "root" },
        }),
        event("workflow.cancelled", { id: "old-cancelled" }),
        event("workflow.resumed", { id: "resumed-reopen" }),
        event("step.started", { id: "resumed-step", stepId: "work" }),
      ],
      {
        track: { runId: "resumed-cycle-run", status: "running", ownerPid: process.pid },
        artifacts: {
          "run.lock": JSON.stringify({
            schemaVersion: 1,
            runId: "resumed-cycle-run",
            pid: process.pid,
            startedAt: "2026-01-01T00:00:00.000Z",
            lastHeartbeatAt: "2026-01-01T00:00:00.000Z",
            nonce: "resumed-cycle-live-lock",
          }),
        },
      },
    );
    await writeRun(
      runsRoot,
      "retried-cycle-run",
      [
        event("workflow.started", { id: "retried-started" }),
        event("workflow.failed", { id: "old-failed" }),
        event("workflow.retryStarted", { id: "retried-reopen" }),
        event("step.started", { id: "retried-step", stepId: "work" }),
      ],
      {
        track: { runId: "retried-cycle-run", status: "running", ownerPid: process.pid },
        artifacts: {
          "run.lock": JSON.stringify({
            schemaVersion: 1,
            runId: "retried-cycle-run",
            pid: process.pid,
            startedAt: "2026-01-01T00:00:00.000Z",
            lastHeartbeatAt: "2026-01-01T00:00:00.000Z",
            nonce: "retried-cycle-live-lock",
          }),
        },
      },
    );

    const resumed = await inspectRunEvidence({
      runsRoot,
      project,
      runId: "resumed-cycle-run",
    });
    expect(resumed.evidence?.execution.state).toBe("active");
    expect(resumed.pendingWaits).toEqual([]);
    expect(resumed.cycles).toEqual([
      expect.objectContaining({
        index: 0,
        current: false,
        terminalEventId: "old-cancelled",
        terminalState: "cancelled",
        pendingWaitCount: 0,
      }),
      expect.objectContaining({
        index: 1,
        current: true,
        reopenedBy: "workflow.resumed",
        reopenedEventId: "resumed-reopen",
        pendingWaitCount: 0,
      }),
    ]);

    const retried = await inspectRunEvidence({
      runsRoot,
      project,
      runId: "retried-cycle-run",
    });
    expect(retried.evidence?.execution.state).toBe("active");
    expect(retried.cycles).toEqual([
      expect.objectContaining({
        index: 0,
        current: false,
        terminalEventId: "old-failed",
        terminalState: "failed",
      }),
      expect.objectContaining({
        index: 1,
        current: true,
        reopenedBy: "workflow.retryStarted",
        reopenedEventId: "retried-reopen",
      }),
    ]);

    // History remains retrievable even though it no longer decides the state.
    const oldTerminal = await retrieveEvidence({
      runsRoot,
      sourceRef: {
        run: { project, runId: "resumed-cycle-run", identityQuality: "explicit" },
        eventId: "old-cancelled",
      },
    });
    expect(oldTerminal.status).toBe("ok");
  });

  it("keeps a failed terminal failure message out of default DTOs", async () => {
    const runsRoot = await makeRunsRoot();
    const canary = "CANARY-FAILURE-MESSAGE";
    const failureEvent = event("workflow.failed", {
      payload: { failure: { code: "step_failed", message: canary } },
    });
    await writeRun(runsRoot, "failed-run", [event("workflow.started"), failureEvent]);

    const inspected = await inspectRunEvidence({ runsRoot, project, runId: "failed-run" });
    expect(inspected.evidence?.execution.state).toBe("failed");
    expect(inspected.failure?.eventType).toBe("workflow.failed");
    expect(inspected.failure?.code).toBe("step_failed");
    expect(JSON.stringify(inspected)).not.toContain(canary);

    const actualExcerpt = await retrieveEvidence({
      runsRoot,
      sourceRef: {
        run: { project, runId: "failed-run", identityQuality: "explicit" },
        eventId: failureEvent.id,
      },
    });
    expect(actualExcerpt.status).toBe("ok");
    if (actualExcerpt.status === "ok") {
      expect(actualExcerpt.excerpt).toContain("step_failed");
    }
  });

  const POSIX = process.platform !== "win32";
  const CAN_CHMOD = POSIX && process.getuid?.() !== 0;
  const RUN_DIR_MESSAGE = "The run directory could not be confined to the runs root.";
  const HOT_RUN_MESSAGE = "The hot run evidence could not be confined to the run directory.";

  function expectFoundUnreadable(
    inspected: Awaited<ReturnType<typeof inspectRunEvidence>>,
    forbidden: readonly string[],
  ): void {
    expect(inspected.status).toBe("found");
    expect(inspected.evidence?.execution).toEqual({
      state: "unknown",
      storage: "unreadable",
      coverage: "unknown",
      diagnostics: [{ code: "unsupported-source", message: HOT_RUN_MESSAGE }],
    });
    expect(inspected.pendingWaits).toEqual([]);
    expect(inspected.cycles).toEqual([]);
    expect(inspected.diagnostics).toEqual([
      { code: "unsupported-source", message: HOT_RUN_MESSAGE },
    ]);
    expect(inspected.lastTimestamp).toBeUndefined();
    const serialized = JSON.stringify(inspected);
    for (const value of forbidden) {
      expect(serialized).not.toContain(value);
    }
    expect(serialized).not.toMatch(/ELOOP|EACCES|ENOENT|ENOTDIR|permission denied|realpath/u);
  }

  it.skipIf(!POSIX)(
    "fails closed for an escaping run-directory symlink without consulting the archive reader",
    async () => {
      const runsRoot = await makeRunsRoot();
      const outsideDir = await makeRunsRoot();
      const canary = "CANARY-ESCAPING-INSPECT-RUN";
      await writeFile(join(outsideDir, "events.jsonl"), "", "utf8");
      await symlink(outsideDir, join(runsRoot, "escape-run"), "dir");
      await writeArchive(
        runsRoot,
        "escape-run",
        { schemaVersion: 2, payloadFormat: "tar.gz", runId: "escape-run", status: "completed" },
        Buffer.from("payload"),
      );
      let archiveCalls = 0;
      const inspected = await inspectRunEvidence({
        runsRoot,
        project,
        runId: "escape-run",
        archive: {
          readArchivedRunEvents: async () => {
            archiveCalls += 1;
            throw new Error("archive reader must not run");
          },
          readArchivedArtifact: async () => {
            archiveCalls += 1;
            throw new Error("archive reader must not run");
          },
        },
      });
      expect(inspected).toEqual({
        status: "not-found",
        pendingWaits: [],
        diagnostics: [{ code: "unsupported-source", message: RUN_DIR_MESSAGE }],
      });
      expect(archiveCalls).toBe(0);
      expect(JSON.stringify(inspected)).not.toContain(outsideDir);
      expect(JSON.stringify(inspected)).not.toContain(canary);
    },
  );

  it.skipIf(!POSIX)(
    "fails closed when events.jsonl or run.lock escapes the run directory",
    async () => {
      const runsRoot = await makeRunsRoot();
      const outsideDir = await makeRunsRoot();
      const canary = "CANARY-ESCAPING-INSPECT-SOURCE";
      const outsideEvents = join(outsideDir, "events.jsonl");
      await writeFile(
        outsideEvents,
        `${JSON.stringify(event("workflow.started", { payload: { message: canary } }))}\n`,
        "utf8",
      );
      const runDir = await writeRun(runsRoot, "escape-events-run", [event("workflow.started")]);
      await unlink(join(runDir, "events.jsonl"));
      await symlink(outsideEvents, join(runDir, "events.jsonl"));
      const escapingEvents = await inspectRunEvidence({
        runsRoot,
        project,
        runId: "escape-events-run",
      });
      expectFoundUnreadable(escapingEvents, [canary, outsideDir, outsideEvents]);

      const outsideLock = join(outsideDir, "run.lock");
      await writeFile(outsideLock, JSON.stringify({ canary, pid: process.pid }), "utf8");
      const lockRunDir = await writeRun(runsRoot, "escape-lock-run", [event("workflow.started")]);
      await symlink(outsideLock, join(lockRunDir, "run.lock"));
      const escapingLock = await inspectRunEvidence({
        runsRoot,
        project,
        runId: "escape-lock-run",
      });
      expectFoundUnreadable(escapingLock, [canary, outsideDir, outsideLock]);
    },
  );

  it.skipIf(!POSIX)("allows an in-root events.jsonl symlink", async () => {
    const runsRoot = await makeRunsRoot();
    const events = [
      event("workflow.started", { id: "evt_start" }),
      event("workflow.completed", { id: "evt_done" }),
    ];
    const runDir = await writeRun(runsRoot, "events-in-root-run", events);
    await unlink(join(runDir, "events.jsonl"));
    await writeFile(
      join(runDir, "events-real.jsonl"),
      `${events.map((entry) => JSON.stringify(entry)).join("\n")}\n`,
      "utf8",
    );
    await symlink("events-real.jsonl", join(runDir, "events.jsonl"));
    await symlink("events-in-root-run", join(runsRoot, "alias-in-root-run"), "dir");

    const inspected = await inspectRunEvidence({
      runsRoot,
      project,
      runId: "events-in-root-run",
    });
    expect(inspected.status).toBe("found");
    expect(inspected.evidence?.execution.state).toBe("completed");
    expect(inspected.evidence?.execution.storage).toBe("hot");
    expect(inspected.evidence?.execution.coverage).toBe("complete");
    expect(inspected.diagnostics).toEqual([]);
    expect(inspected.cycles).toHaveLength(1);

    const aliased = await inspectRunEvidence({
      runsRoot,
      project,
      runId: "alias-in-root-run",
    });
    expect(aliased.status).toBe("found");
    expect(aliased.evidence?.execution.state).toBe("completed");
    expect(aliased.evidence?.execution.storage).toBe("hot");
    expect(aliased.evidence?.execution.coverage).toBe("complete");
  });

  it.skipIf(!POSIX)(
    "fails closed on self-symlink loops for the run directory and hot sources",
    async () => {
      const runsRoot = await makeRunsRoot();
      await symlink("loop-run", join(runsRoot, "loop-run"), "dir");
      const loopRun = await inspectRunEvidence({
        runsRoot,
        project,
        runId: "loop-run",
      });
      expect(loopRun).toEqual({
        status: "not-found",
        pendingWaits: [],
        diagnostics: [{ code: "unsupported-source", message: RUN_DIR_MESSAGE }],
      });
      expect(JSON.stringify(loopRun)).not.toContain(join(runsRoot, "loop-run"));

      const runDir = await writeRun(runsRoot, "loop-events-run", [event("workflow.started")]);
      await unlink(join(runDir, "events.jsonl"));
      await symlink("events.jsonl", join(runDir, "events.jsonl"));
      expectFoundUnreadable(
        await inspectRunEvidence({ runsRoot, project, runId: "loop-events-run" }),
        [join(runDir, "events.jsonl")],
      );

      const lockRunDir = await writeRun(runsRoot, "loop-lock-run", [event("workflow.started")]);
      await symlink("run.lock", join(lockRunDir, "run.lock"));
      expectFoundUnreadable(
        await inspectRunEvidence({ runsRoot, project, runId: "loop-lock-run" }),
        [join(lockRunDir, "run.lock")],
      );
    },
  );

  it.skipIf(!CAN_CHMOD)(
    "fails closed on EACCES permission errors in the hot preflight",
    async () => {
      const runsRoot = await makeRunsRoot();
      const canary = "CANARY-INSPECT-DENIED";
      const runDir = await writeRun(runsRoot, "denied-run", [event("workflow.started")], {
        artifacts: { "state.json": JSON.stringify({ output: canary }) },
      });
      await chmod(runDir, 0o000);
      try {
        expectFoundUnreadable(
          await inspectRunEvidence({ runsRoot, project, runId: "denied-run" }),
          [canary, runDir],
        );
      } finally {
        await chmod(runDir, 0o755);
      }

      await chmod(runsRoot, 0o000);
      try {
        const denied = await inspectRunEvidence({ runsRoot, project, runId: "denied-run" });
        expect(denied).toEqual({
          status: "not-found",
          pendingWaits: [],
          diagnostics: [{ code: "unsupported-source", message: RUN_DIR_MESSAGE }],
        });
        expect(JSON.stringify(denied)).not.toContain(runsRoot);
      } finally {
        await chmod(runsRoot, 0o755);
      }
    },
  );
});
