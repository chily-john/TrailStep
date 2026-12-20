import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import type { Event } from "../../../contracts/events/events.types.js";
import { isLifecycleReopenEvent } from "./lifecycle-cycle.js";
import { readEventTailBounded } from "./tail.js";
import { waitEventBranchId, waitEventKey } from "./wait-events.js";

function event(
  index: number,
  type: Event["type"],
  payload: Record<string, unknown> = {},
  stepId?: string,
): Event {
  return {
    id: `evt_${index}`,
    runId: "run-tail",
    workflowId: "workflow-tail",
    ...(stepId === undefined ? {} : { stepId }),
    type,
    timestamp: new Date(Date.UTC(2026, 0, 1, 0, 0, index)).toISOString(),
    schemaVersion: "v0",
    payload,
  };
}

function trail(events: readonly Event[]): string {
  return `${events.map((entry) => JSON.stringify(entry)).join("\n")}\n`;
}

/**
 * Test-local copy of the state-sufficient stop predicate (the production
 * convenience wrapper was removed as dead code): reopen, terminal, or an
 * unresolved wait closes the state question.
 */
function stateTailStop(): (event: Event) => boolean {
  const resolvedWaitKeys = new Set<string>();
  const resolvedSteps = new Set<string>();
  const unscopedCancelledSteps = new Set<string>();
  return (event: Event): boolean => {
    if (event.type === "wait.satisfied" || event.type === "wait.failed") {
      const key = waitEventKey(event);
      if (key !== undefined) resolvedWaitKeys.add(key);
      return false;
    }
    if (event.type === "step.cancelled") {
      const branchId = waitEventBranchId(event);
      if (event.stepId !== undefined) {
        const explicitBranchId =
          typeof event.payload.branchId === "string" && event.payload.branchId.length > 0
            ? event.payload.branchId
            : undefined;
        if (explicitBranchId === undefined) {
          unscopedCancelledSteps.add(event.stepId);
        } else {
          resolvedSteps.add(`${branchId}\u0000${event.stepId}`);
        }
      }
      return false;
    }
    if (isLifecycleReopenEvent(event)) return true;
    if (
      event.type === "workflow.completed" ||
      event.type === "workflow.failed" ||
      event.type === "workflow.cancelled"
    ) {
      return true;
    }
    if (event.type === "wait.started") {
      const key = waitEventKey(event);
      if (key !== undefined && resolvedWaitKeys.has(key)) return false;
      const branchId = waitEventBranchId(event);
      const stepId = event.stepId;
      if (stepId !== undefined) {
        if (resolvedSteps.has(`${branchId}\u0000${stepId}`)) return false;
        if (branchId === "root" && unscopedCancelledSteps.has(stepId)) return false;
      }
      return true;
    }
    return false;
  };
}

function largeTrail(count: number): readonly Event[] {
  const events: Event[] = [];
  for (let index = 0; index < count; index += 1) {
    events.push(event(index, "step.started", { padding: "x".repeat(900) }));
  }
  return events;
}

describe("readEventTailBounded", () => {
  it("reads the newest events and stops at the predicate", async () => {
    const dir = await mkdtemp(join(tmpdir(), "trailstep-tail-"));
    const eventsFile = join(dir, "events.jsonl");
    await writeFile(
      eventsFile,
      trail([
        event(0, "workflow.started"),
        event(1, "step.started"),
        event(2, "workflow.completed", { output: { ok: true } }),
      ]),
      "utf8",
    );

    const read = await readEventTailBounded({
      eventsFile,
      maxBytes: 64 * 1024,
      stop: (candidate) => candidate.type === "workflow.completed",
    });

    expect(read.status).toBe("ok");
    expect(read.complete).toBe(true);
    expect(read.events.map((entry) => entry.type)).toEqual(["workflow.completed"]);
    expect(read.eventsRead).toBe(1);
  });

  it("crosses chunk boundaries and preserves trail order", async () => {
    const dir = await mkdtemp(join(tmpdir(), "trailstep-tail-"));
    const eventsFile = join(dir, "events.jsonl");
    const events = largeTrail(400);
    await writeFile(eventsFile, trail(events), "utf8");

    const read = await readEventTailBounded({
      eventsFile,
      maxBytes: 1024 * 1024,
      stop: (candidate) => candidate.type === "workflow.started",
    });

    expect(read.complete).toBe(true);
    expect(read.events).toHaveLength(events.length);
    expect(read.events.map((entry) => entry.id)).toEqual(events.map((entry) => entry.id));
  });

  it("skips a torn trailing line and a malformed line without failing", async () => {
    const dir = await mkdtemp(join(tmpdir(), "trailstep-tail-"));
    const eventsFile = join(dir, "events.jsonl");
    await writeFile(
      eventsFile,
      `${trail([event(0, "workflow.started"), event(1, "step.started")])}{not json}\n{"partial"`,
      "utf8",
    );

    const read = await readEventTailBounded({
      eventsFile,
      maxBytes: 64 * 1024,
      stop: (candidate) => candidate.type === "workflow.started",
    });

    expect(read.complete).toBe(true);
    expect(read.events.map((entry) => entry.type)).toEqual(["workflow.started", "step.started"]);
  });

  it("survives multibyte characters split across read chunks", async () => {
    const dir = await mkdtemp(join(tmpdir(), "trailstep-tail-"));
    const eventsFile = join(dir, "events.jsonl");
    const events = [
      event(0, "workflow.started", { note: "日本語のメッセージ".repeat(4000) }),
      event(1, "workflow.completed", { output: {} }),
    ];
    await writeFile(eventsFile, trail(events), "utf8");

    const read = await readEventTailBounded({
      eventsFile,
      maxBytes: 1024 * 1024,
      stop: (candidate) => candidate.type === "workflow.started",
    });

    expect(read.complete).toBe(true);
    expect(read.events.map((entry) => entry.type)).toEqual([
      "workflow.started",
      "workflow.completed",
    ]);
  });

  it("returns missing/unreadable statuses", async () => {
    const dir = await mkdtemp(join(tmpdir(), "trailstep-tail-"));
    const missing = await readEventTailBounded({
      eventsFile: join(dir, "missing.jsonl"),
      maxBytes: 64 * 1024,
      stop: () => true,
    });
    expect(missing.status).toBe("missing");
    expect(missing.complete).toBe(false);
  });
});

describe("bounded tail reader state-stop pins", () => {
  it("stops at the current-cycle reopen instead of reading an older cycle", async () => {
    const dir = await mkdtemp(join(tmpdir(), "trailstep-tail-"));
    const eventsFile = join(dir, "events.jsonl");
    const events: Event[] = [event(0, "workflow.started")];
    for (let cycle = 0; cycle < 3; cycle += 1) {
      events.push(event(events.length, "workflow.completed", { output: {} }));
      events.push(event(events.length, "workflow.resumed", { resumedStepId: "work" }));
      events.push(event(events.length, "step.started"));
    }
    for (let index = 0; index < 100; index += 1) {
      events.push(event(events.length, "step.started"));
    }
    await writeFile(eventsFile, trail(events), "utf8");

    const read = await readEventTailBounded({
      stop: stateTailStop(),
      eventsFile,
      maxBytes: 64 * 1024,
    });

    expect(read.complete).toBe(true);
    // The reopen is included, and the newest step events after it, never the
    // superseded cycles.
    expect(read.events.some((entry) => entry.type === "workflow.resumed")).toBe(true);
    expect(read.events.filter((entry) => entry.type === "workflow.completed")).toHaveLength(0);
    expect(read.eventsRead).toBeLessThan(110);
  });

  it("stops at an unresolved wait and crosses a resolved one", async () => {
    const dir = await mkdtemp(join(tmpdir(), "trailstep-tail-"));
    const eventsFile = join(dir, "events.jsonl");
    await writeFile(
      eventsFile,
      trail([
        event(0, "workflow.started"),
        event(1, "wait.started", { waitId: "first" }, "wait"),
        event(2, "wait.satisfied", { waitId: "first" }, "wait"),
        event(3, "wait.started", { waitId: "second" }, "wait"),
        event(4, "wait.satisfied", { waitId: "second" }, "wait"),
        event(5, "step.started"),
      ]),
      "utf8",
    );

    const resolved = await readEventTailBounded({
      stop: stateTailStop(),
      eventsFile,
      maxBytes: 64 * 1024,
    });
    expect(resolved.complete).toBe(true);
    expect(resolved.events.filter((entry) => entry.type === "wait.started")).toHaveLength(2);

    await writeFile(
      eventsFile,
      trail([
        event(0, "workflow.started"),
        event(1, "wait.started", { waitId: "first" }, "wait"),
        event(2, "wait.satisfied", { waitId: "first" }, "wait"),
        event(3, "step.started"),
        event(4, "wait.started", { waitId: "second" }, "wait"),
      ]),
      "utf8",
    );
    const awaiting = await readEventTailBounded({
      stop: stateTailStop(),
      eventsFile,
      maxBytes: 64 * 1024,
    });
    expect(awaiting.complete).toBe(true);
    expect(awaiting.events.map((entry) => entry.type)).toEqual(["wait.started"]);
    expect(awaiting.events.at(-1)?.payload.waitId).toBe("second");
  });

  it("reads unknown and legacy event lines without rejecting them (D5 leniency)", async () => {
    const dir = await mkdtemp(join(tmpdir(), "trailstep-tail-"));
    const eventsFile = join(dir, "events.jsonl");
    const legacyLine = JSON.stringify({
      id: "evt_legacy",
      type: "legacy.runAnnotation",
      timestamp: "2026-01-01T00:00:01.000Z",
      payload: { legacyField: true },
    });
    const lines = [
      JSON.stringify(event(0, "workflow.started")),
      legacyLine,
      JSON.stringify(event(2, "workflow.completed", { output: {} })),
    ];
    await writeFile(eventsFile, `${lines.join("\n")}\n`, "utf8");

    const read = await readEventTailBounded({
      eventsFile,
      maxBytes: 64 * 1024,
      stop: (candidate) => candidate.type === "workflow.started",
    });

    expect(read.status).toBe("ok");
    expect(read.complete).toBe(true);
    expect(read.eventsRead).toBe(3);
    expect(read.events.map((entry) => entry.type)).toEqual([
      "workflow.started",
      "legacy.runAnnotation",
      "workflow.completed",
    ]);
  });

  it("reads one event for a terminal run", async () => {
    const dir = await mkdtemp(join(tmpdir(), "trailstep-tail-"));
    const eventsFile = join(dir, "events.jsonl");
    const events = [...largeTrail(9999), event(9999, "workflow.completed", { output: {} })];
    await writeFile(eventsFile, trail(events), "utf8");

    const read = await readEventTailBounded({
      stop: stateTailStop(),
      eventsFile,
      maxBytes: 64 * 1024,
    });

    expect(read.complete).toBe(true);
    expect(read.bytesRead).toBeLessThanOrEqual(64 * 1024);
    expect(read.eventsRead).toBe(1);
  });

  it("stays within 64 KiB / 60 events for 400-cycle waiting and completed trails", async () => {
    for (const terminal of ["waiting", "completed"] as const) {
      const dir = await mkdtemp(join(tmpdir(), "trailstep-tail-"));
      const eventsFile = join(dir, "events.jsonl");
      const events: Event[] = [];
      for (let cycle = 0; cycle < 400; cycle += 1) {
        events.push(event(events.length, "workflow.started"));
        events.push(event(events.length, "step.started", { padding: "x".repeat(800) }));
        if (cycle < 399) {
          events.push(event(events.length, "workflow.completed", { output: {} }));
          events.push(event(events.length, "workflow.resumed", { resumedStepId: "work" }));
        }
      }
      if (terminal === "waiting") {
        events.push(event(events.length, "wait.started", { waitId: "pending" }));
      } else {
        events.push(event(events.length, "workflow.completed", { output: {} }));
      }
      await writeFile(eventsFile, trail(events), "utf8");

      const read = await readEventTailBounded({
        stop: stateTailStop(),
        eventsFile,
        maxBytes: 64 * 1024,
      });

      expect(read.complete).toBe(true);
      expect(read.bytesRead).toBeLessThanOrEqual(64 * 1024);
      expect(read.eventsRead).toBeLessThanOrEqual(60);
    }
  });

  it("fails closed for a 10k-event single-cycle unfinished trail", async () => {
    const dir = await mkdtemp(join(tmpdir(), "trailstep-tail-"));
    const eventsFile = join(dir, "events.jsonl");
    const events = largeTrail(10_000).map((entry, index) =>
      index === 0 ? { ...entry, type: "workflow.started" as const } : entry,
    );
    await writeFile(eventsFile, trail(events), "utf8");

    const read = await readEventTailBounded({
      stop: stateTailStop(),
      eventsFile,
      maxBytes: 64 * 1024,
    });

    expect(read.complete).toBe(false);
    expect(read.bytesRead).toBeLessThanOrEqual(64 * 1024);
  });
});
