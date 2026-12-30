import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import type { Event } from "../../../contracts/events/events.types.js";
import { classifyRunState } from "./classify-run-state.js";
import {
  describeWatchCrash,
  extractWatchTerminalFailure,
  readWatchRunEventsSince,
  readWatchRunTrail,
  resolveWatchStop,
} from "./watch-observation.js";

function event(type: Event["type"], payload: Record<string, unknown> = {}): Event {
  return {
    id: `evt-${type}`,
    runId: "run-1",
    workflowId: "wf",
    type,
    timestamp: "2026-01-01T00:00:00.000Z",
    schemaVersion: "v0",
    payload,
  };
}

describe("shared watch observation helpers", () => {
  it("extracts terminal failure with the one shared precedence", () => {
    expect(
      extractWatchTerminalFailure(
        event("workflow.failed", {
          failure: { code: "boom", message: "from failure", details: { x: 1 } },
          message: "from event",
        }),
      ),
    ).toEqual({ code: "boom", message: "from failure", details: { x: 1 } });
    expect(extractWatchTerminalFailure(event("workflow.failed", { message: "top" }))).toEqual({
      code: "workflow_failed",
      message: "top",
    });
    expect(extractWatchTerminalFailure(event("workflow.cancelled", { reason: "stop" }))).toBe(
      undefined,
    );
    expect(
      extractWatchTerminalFailure(
        event("workflow.cancelled", { failure: { code: "cancel", message: "cancelled" } }),
      ),
    ).toEqual({ code: "cancel", message: "cancelled" });
  });

  it("projects crash code/reason from the classifier diagnostics", async () => {
    const runDir = await mkdtemp(join(tmpdir(), "trailstep-watch-observation-"));
    const stale = await classifyRunState({
      runDir,
      events: [event("workflow.started")],
      lock: null,
    });
    expect(describeWatchCrash(stale)).toEqual({
      code: "no-live-process",
      reason: "No live process holds the run lock and no terminal event was recorded.",
    });
    const empty = await classifyRunState({ runDir, events: [], lock: null });
    expect(describeWatchCrash(empty)).toEqual({
      code: "no-live-process",
      reason: "No live process holds the run lock and no terminal event was recorded.",
    });
    const unknown = await classifyRunState({
      runDir,
      events: [
        event("workflow.started"),
        event("wait.started", { waitId: "w1", branchId: "root" }),
        event("workflow.cancelRequested"),
      ],
      lock: null,
    });
    expect(unknown.state).toBe("unknown");
    expect(describeWatchCrash(unknown)).toMatchObject({ code: "unknown-run-state" });
    expect(describeWatchCrash(unknown).reason).toContain("Cancellation was requested");
  });

  it("includes lock owner pid and liveness in crash diagnostics when a run.lock exists", async () => {
    const runDir = await mkdtemp(join(tmpdir(), "trailstep-watch-observation-lock-"));
    const deadLock = {
      schemaVersion: 1 as const,
      runId: "run-1",
      pid: 2_147_483_646,
      startedAt: "2026-01-01T00:00:00.000Z",
      lastHeartbeatAt: "2026-01-01T00:00:00.000Z",
      nonce: "dead-owner",
    };
    const dead = await classifyRunState({
      runDir,
      events: [event("workflow.started")],
      lock: deadLock,
      pidIsAlive: () => false,
    });
    expect(describeWatchCrash(dead)).toEqual({
      code: "no-live-process",
      reason: "No live process holds the run lock and no terminal event was recorded.",
      ownerPid: 2_147_483_646,
      ownerAlive: false,
    });

    const partialDead = await classifyRunState({
      runDir,
      events: [event("workflow.started")],
      lock: deadLock,
      pidIsAlive: () => false,
      eventsComplete: false,
    });
    expect(partialDead.state).toBe("unknown");
    expect(describeWatchCrash(partialDead)).toMatchObject({
      code: "unknown-run-state",
      ownerPid: 2_147_483_646,
      ownerAlive: false,
    });

    const live = await classifyRunState({
      runDir,
      events: [event("workflow.started")],
      lock: { ...deadLock, pid: process.pid },
      pidIsAlive: () => true,
      eventsComplete: false,
    });
    expect(live.state).toBe("active");
    expect(resolveWatchStop(live)).toMatchObject({
      state: "in-progress",
      canonicalState: "active",
      shouldStop: false,
    });
    expect(resolveWatchStop(live).crash).toBeUndefined();
  });

  it("decides stop/watch semantics for attention and terminal waits", async () => {
    const runDir = await mkdtemp(join(tmpdir(), "trailstep-watch-observation-stop-"));
    const waiting = await classifyRunState({
      runDir,
      events: [
        event("workflow.started"),
        event("wait.started", { waitId: "w1", branchId: "root" }),
      ],
      lock: null,
    });
    expect(resolveWatchStop(waiting).shouldStop).toBe(true);
    expect(resolveWatchStop(waiting, { waitFor: "terminal" }).shouldStop).toBe(false);
    const terminal = await classifyRunState({
      runDir,
      events: [event("workflow.started"), event("workflow.completed", { output: { ok: true } })],
      lock: null,
    });
    expect(resolveWatchStop(terminal, { waitFor: "terminal" })).toMatchObject({
      shouldStop: true,
      state: "terminal",
    });
  });

  it("treats a not-yet-created events trail as empty and a vanished run as missing", async () => {
    const runDir = await mkdtemp(join(tmpdir(), "trailstep-watch-observation-events-"));
    const eventsFile = join(runDir, "events.jsonl");
    await expect(
      readWatchRunEventsSince({
        runDir,
        eventsFile,
        cursor: 7,
        missingRunError: () => new Error("run vanished"),
      }),
    ).resolves.toEqual({ text: "", offset: 7, entries: [] });
    await writeFile(eventsFile, `${JSON.stringify(event("workflow.started"))}\n`, "utf8");
    await expect(readWatchRunTrail(runDir)).resolves.toHaveLength(1);
    await expect(readWatchRunTrail(join(runDir, "missing"))).resolves.toEqual([]);
  });
});
