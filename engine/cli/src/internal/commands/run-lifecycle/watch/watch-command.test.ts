import { spawn } from "node:child_process";
import { appendFile, mkdir, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";

import type { authoring } from "@trailstep/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { main } from "../../../../index.js";
import { markProjectRoot } from "../../../../test-support/project-root-fixture.js";

type Event<TPayload extends Record<string, unknown> = Record<string, unknown>> =
  authoring.Event<TPayload>;

// node:timers/promises is not intercepted by vitest fake timers; route the
// watch command's poll sleep through global setTimeout so fake timers drive it.
vi.mock("node:timers/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:timers/promises")>();
  const abortError = (): Error => {
    const error = new Error("The operation was aborted");
    error.name = "AbortError";
    return error;
  };
  return {
    ...actual,
    setTimeout: (
      ms: number,
      _value?: unknown,
      options?: { readonly signal?: AbortSignal },
    ): Promise<void> =>
      new Promise<void>((resolve, reject) => {
        if (options?.signal?.aborted === true) {
          reject(abortError());
          return;
        }
        const timer = setTimeout(resolve, ms);
        options?.signal?.addEventListener(
          "abort",
          () => {
            clearTimeout(timer);
            reject(abortError());
          },
          { once: true },
        );
      }),
  };
});
const realSetTimeout = globalThis.setTimeout;

function useFakeClock(now = 0): void {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  vi.setSystemTime(now);
}

async function waitForFakeTimerScheduled(): Promise<void> {
  for (let attempt = 0; attempt < 1_000; attempt += 1) {
    if (vi.getTimerCount() > 0) {
      return;
    }
    await new Promise<void>((resolve) => realSetTimeout(resolve, 0));
  }
  throw new Error("watch did not schedule its poll timer");
}

async function driveFakeTimersUntil<T>(
  promise: Promise<T>,
  stepMs = 50,
  maxSteps = 500,
): Promise<T> {
  let settled = false;
  let value: T | undefined;
  let failure: unknown;
  void promise.then(
    (result) => {
      settled = true;
      value = result;
    },
    (error: unknown) => {
      settled = true;
      failure = error;
    },
  );
  for (let step = 0; step < maxSteps && !settled; step += 1) {
    // Yield the real event loop so disk I/O in the current poll completes and
    // the next fake poll timer is scheduled before time advances.
    await new Promise<void>((resolve) => realSetTimeout(resolve, 0));
    if (settled) break;
    if (vi.getTimerCount() > 0) {
      await vi.advanceTimersByTimeAsync(stepMs);
    }
  }
  if (!settled) {
    throw new Error("fake timers did not settle the watch within the step budget");
  }
  if (failure !== undefined) {
    throw failure;
  }
  return value as T;
}

afterEach(() => {
  vi.useRealTimers();
});

function event(
  type: Event["type"],
  options: { readonly stepId?: string; readonly payload?: Record<string, unknown> } = {},
): Event {
  return {
    id: `${type}-${options.stepId ?? "workflow"}`,
    runId: "watch-run",
    workflowId: "watch-workflow",
    ...(options.stepId ? { stepId: options.stepId } : {}),
    type,
    timestamp: "2024-01-01T00:00:00.000Z",
    schemaVersion: "v0",
    payload: options.payload ?? {},
  };
}

async function writeRunEvents(
  cwd: string,
  runName: string,
  events: readonly Event[],
): Promise<string> {
  const runDir = join(cwd, ".trailstep", "runs", runName);
  await mkdir(runDir, { recursive: true });
  await writeFile(
    join(runDir, "events.jsonl"),
    `${events.map((runEvent) => JSON.stringify(runEvent)).join("\n")}\n`,
    "utf8",
  );
  return runDir;
}

async function appendRunEvent(cwd: string, runName: string, runEvent: Event): Promise<void> {
  await appendFile(
    join(cwd, ".trailstep", "runs", runName, "events.jsonl"),
    `${JSON.stringify(runEvent)}\n`,
    "utf8",
  );
}

async function writeRunTrack(
  cwd: string,
  runName: string,
  status = "running",
  ownerPid: number = process.pid,
): Promise<void> {
  await writeFile(
    join(cwd, ".trailstep", "runs", runName, "track.json"),
    `${JSON.stringify({
      runId: runName,
      workflowId: "watch-workflow",
      status,
      ownerPid,
    })}\n`,
    "utf8",
  );
}

async function writeTrackOnlyRun(cwd: string, runName: string): Promise<void> {
  await mkdir(join(cwd, ".trailstep", "runs", runName), { recursive: true });
  await writeRunTrack(cwd, runName);
}

async function writeLiveLock(cwd: string, runName: string): Promise<void> {
  await writeFile(
    join(cwd, ".trailstep", "runs", runName, "run.lock"),
    JSON.stringify({
      schemaVersion: 1,
      runId: runName,
      pid: process.pid,
      startedAt: "2024-01-01T00:00:00.000Z",
      lastHeartbeatAt: "2024-01-01T00:00:00.000Z",
      nonce: `watch-command-lock-${runName}`,
    }),
    "utf8",
  );
}

describe("watch command", () => {
  it("prints existing events for a completed run", async ({ task }) => {
    const cwd = join("node_modules", ".tmp-trailstep-watch-tests", task.id);
    await rm(cwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    await writeRunEvents(cwd, "completed-run", [
      event("step.started", {
        stepId: "delegate-turn",
        payload: { title: "Delegate turn", kind: "agent" },
      }),
      event("step.display", {
        stepId: "delegate-turn",
        payload: { message: "Found likely issue in parser normalization" },
      }),
      event("step.completed", { stepId: "delegate-turn" }),
      event("workflow.completed", { payload: { output: { ok: true } } }),
    ]);
    const lines: string[] = [];
    const errors: string[] = [];

    await expect(
      main({
        argv: ["watch", "completed-run"],
        cwd,
        io: {
          writeLine: (line) => lines.push(line),
          writeError: (line) => errors.push(line),
        },
      }),
    ).resolves.toBe(0);

    expect(errors).toEqual([]);
    expect(lines).toContain("→ Delegate turn (agent)");
    expect(lines).toContain("• Found likely issue in parser normalization");
    expect(lines).toContain("✓ delegate-turn");
    expect(lines).toContain("✓ Workflow completed");
  });

  it("follows a live run and receives appended events", async ({ task }) => {
    const cwd = join("node_modules", ".tmp-trailstep-watch-tests", task.id);
    await rm(cwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    await writeRunEvents(cwd, "live-run", [
      event("step.started", { stepId: "delegate-turn", payload: { title: "Delegate turn" } }),
    ]);
    await writeRunTrack(cwd, "live-run");
    await writeLiveLock(cwd, "live-run");
    const lines: string[] = [];

    useFakeClock();
    const watchPromise = main({
      argv: ["watch", "live-run"],
      cwd,
      io: { writeLine: (line) => lines.push(line), writeError: () => undefined },
    });
    await waitForFakeTimerScheduled();

    await appendRunEvent(
      cwd,
      "live-run",
      event("step.display", {
        stepId: "delegate-turn",
        payload: { message: "Appended while watching" },
      }),
    );
    await appendRunEvent(cwd, "live-run", event("workflow.completed"));

    await expect(driveFakeTimersUntil(watchPromise)).resolves.toBe(0);
    expect(lines).toContain("• Appended while watching");
  });

  it("prints a waiting run and exits", async ({ task }) => {
    const cwd = join("node_modules", ".tmp-trailstep-watch-tests", task.id);
    await rm(cwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    await writeRunEvents(cwd, "waiting-run", [
      event("wait.started", {
        stepId: "delegate-turn",
        payload: { waitId: "approval", kind: "input", message: "Should I update snapshots?" },
      }),
    ]);
    const lines: string[] = [];
    const errors: string[] = [];

    await expect(
      main({
        argv: ["watch", "waiting-run"],
        cwd,
        io: {
          writeLine: (line) => lines.push(line),
          writeError: (line) => errors.push(line),
        },
      }),
    ).resolves.toBe(0);

    expect(errors).toEqual([]);
    expect(lines).toEqual(["? Waiting for approval: Should I update snapshots?"]);
  });

  it("prints parseable JSONL", async ({ task }) => {
    const cwd = join("node_modules", ".tmp-trailstep-watch-tests", task.id);
    await rm(cwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    await writeRunEvents(cwd, "jsonl-run", [
      event("step.progress", { stepId: "delegate-turn", payload: { message: "Halfway" } }),
      event("workflow.completed"),
    ]);
    const lines: string[] = [];

    await expect(
      main({
        argv: ["watch", "jsonl-run", "--jsonl"],
        cwd,
        io: { writeLine: (line) => lines.push(line), writeError: () => undefined },
      }),
    ).resolves.toBe(0);

    expect(lines).toHaveLength(2);
    expect(lines.map((line) => JSON.parse(line))).toMatchObject([
      { type: "step.progress", payload: { message: "Halfway" } },
      { type: "workflow.completed" },
    ]);
  });

  it("prints one JSON snapshot document with --json", async ({ task }) => {
    const cwd = join("node_modules", ".tmp-trailstep-watch-tests", task.id);
    await rm(cwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    const runDir = await writeRunEvents(cwd, "json-run", [
      event("step.progress", { stepId: "delegate-turn", payload: { message: "Halfway" } }),
      event("workflow.completed"),
    ]);
    const lines: string[] = [];

    await expect(
      main({
        argv: ["watch", "json-run", "--json"],
        cwd,
        io: { writeLine: (line) => lines.push(line), writeError: () => undefined },
      }),
    ).resolves.toBe(0);

    expect(lines).toHaveLength(1);
    const snapshot = JSON.parse(lines[0] as string) as {
      readonly runId?: string;
      readonly runDir?: string;
      readonly state?: string;
      readonly events?: readonly { readonly type?: string }[];
    };
    expect(snapshot.runId).toBe("json-run");
    expect(snapshot.runDir).toBe(resolve(runDir));
    expect(snapshot.state).toBe("terminal");
    expect(snapshot.events?.map((entry) => entry.type)).toEqual([
      "step.progress",
      "workflow.completed",
    ]);
  });

  it("reclassifies and stops when the run lock disappears without new events", async ({ task }) => {
    const cwd = join("node_modules", ".tmp-trailstep-watch-tests", task.id);
    await rm(cwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    const runDir = await writeRunEvents(cwd, "lock-lost-run", [
      event("step.started", { stepId: "delegate-turn" }),
    ]);
    await writeRunTrack(cwd, "lock-lost-run");
    await writeLiveLock(cwd, "lock-lost-run");
    const errors: string[] = [];

    useFakeClock();
    const watchPromise = main({
      argv: ["watch", "lock-lost-run", "--jsonl"],
      cwd,
      io: { writeLine: () => undefined, writeError: (line) => errors.push(line) },
    });
    await waitForFakeTimerScheduled();
    await rm(join(runDir, "run.lock"), { force: true });

    await expect(driveFakeTimersUntil(watchPromise)).resolves.toBe(2);
    expect(errors.join("\n")).toContain("Watch stopped: run crashed.");
  });

  it("settles as crashed when the lock owner dies while following", async ({ task }) => {
    const cwd = join("node_modules", ".tmp-trailstep-watch-tests", task.id);
    await rm(cwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    const runDir = await writeRunEvents(cwd, "dead-owner-run", [
      event("step.started", { stepId: "delegate-turn" }),
    ]);
    await writeRunTrack(cwd, "dead-owner-run");
    const owner = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], {
      stdio: "ignore",
    });
    try {
      await new Promise<void>((resolve, reject) => {
        owner.once("spawn", resolve);
        owner.once("error", reject);
      });
      await writeFile(
        join(runDir, "run.lock"),
        JSON.stringify({
          schemaVersion: 1,
          runId: "dead-owner-run",
          pid: owner.pid,
          startedAt: "2024-01-01T00:00:00.000Z",
          lastHeartbeatAt: "2024-01-01T00:00:00.000Z",
          nonce: "dead-owner-lock",
        }),
        "utf8",
      );

      useFakeClock();
      const errors: string[] = [];
      const watchPromise = main({
        argv: ["watch", "dead-owner-run", "--jsonl"],
        cwd,
        io: { writeLine: () => undefined, writeError: (line) => errors.push(line) },
      });
      await waitForFakeTimerScheduled();

      const exited = new Promise<void>((resolve) => owner.once("exit", () => resolve()));
      owner.kill("SIGKILL");
      await exited;

      await expect(driveFakeTimersUntil(watchPromise)).resolves.toBe(2);
      expect(errors.join("\n")).toContain("Watch stopped: run crashed.");
    } finally {
      if (owner.exitCode === null && owner.signalCode === null) {
        owner.kill("SIGKILL");
      }
    }
  }, 10_000);

  it("treats a track-only run as an empty trail and stops unknown with --no-follow", async ({
    task,
  }) => {
    const cwd = join("node_modules", ".tmp-trailstep-watch-tests", task.id);
    await rm(cwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    await writeTrackOnlyRun(cwd, "track-only-run");
    const lines: string[] = [];
    const errors: string[] = [];

    await expect(
      main({
        argv: ["watch", "track-only-run", "--no-follow"],
        cwd,
        io: {
          writeLine: (line) => lines.push(line),
          writeError: (line) => errors.push(line),
        },
      }),
    ).resolves.toBe(3);

    expect(lines).toEqual([]);
    expect(errors.join("\n")).toContain("Watch stopped: run state is unknown.");
  });

  it("keeps polling a track-only run and prints the first appended event", async ({ task }) => {
    const cwd = join("node_modules", ".tmp-trailstep-watch-tests", task.id);
    await rm(cwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    await writeTrackOnlyRun(cwd, "track-only-follow-run");
    await writeLiveLock(cwd, "track-only-follow-run");
    const lines: string[] = [];

    useFakeClock();
    const watchPromise = main({
      argv: ["watch", "track-only-follow-run"],
      cwd,
      io: { writeLine: (line) => lines.push(line), writeError: () => undefined },
    });
    await waitForFakeTimerScheduled();
    await appendRunEvent(
      cwd,
      "track-only-follow-run",
      event("step.display", {
        stepId: "delegate-turn",
        payload: { message: "First event after publish" },
      }),
    );
    await appendRunEvent(cwd, "track-only-follow-run", event("workflow.completed"));

    await expect(driveFakeTimersUntil(watchPromise)).resolves.toBe(0);
    expect(lines).toContain("• First event after publish");
  });

  it("fails when the run directory disappears while following", { timeout: 5_000 }, async ({
    task,
  }) => {
    const cwd = join("node_modules", ".tmp-trailstep-watch-tests", task.id);
    await rm(cwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    const runDir = await writeRunEvents(cwd, "vanishing-run", [
      event("step.started", { stepId: "delegate-turn" }),
    ]);
    await writeRunTrack(cwd, "vanishing-run");
    await writeLiveLock(cwd, "vanishing-run");
    const errors: string[] = [];

    useFakeClock();
    const watchPromise = main({
      argv: ["watch", "vanishing-run"],
      cwd,
      io: { writeLine: () => undefined, writeError: (line) => errors.push(line) },
    });
    await waitForFakeTimerScheduled();
    await rm(runDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });

    await expect(driveFakeTimersUntil(watchPromise)).resolves.toBe(1);
    expect(errors.join("\n")).toContain("Run not found or unreadable: vanishing-run");
  });

  it("fails clearly for a missing run", async ({ task }) => {
    const cwd = join("node_modules", ".tmp-trailstep-watch-tests", task.id);
    await rm(cwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    const errors: string[] = [];

    await expect(
      main({
        argv: ["watch", "missing-run"],
        cwd,
        io: { writeLine: () => undefined, writeError: (line) => errors.push(line) },
      }),
    ).resolves.toBe(1);

    expect(errors.join("\n")).toContain("Run not found or unreadable: missing-run");
  });

  it("exits when workflow.completed is appended", async ({ task }) => {
    const cwd = join("node_modules", ".tmp-trailstep-watch-tests", task.id);
    await rm(cwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    await writeRunEvents(cwd, "terminal-run", [event("step.started", { stepId: "one" })]);
    await writeRunTrack(cwd, "terminal-run");
    await writeLiveLock(cwd, "terminal-run");

    useFakeClock();
    const watchPromise = main({
      argv: ["watch", "terminal-run", "--jsonl"],
      cwd,
      io: { writeLine: () => undefined, writeError: () => undefined },
    });
    await waitForFakeTimerScheduled();
    await appendRunEvent(cwd, "terminal-run", event("workflow.completed"));

    await expect(driveFakeTimersUntil(watchPromise)).resolves.toBe(0);
  });

  it("stops on a canonical unknown state (crashed through unknown)", async ({ task }) => {
    const cwd = join("node_modules", ".tmp-trailstep-watch-tests", task.id);
    await rm(cwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    await writeRunEvents(cwd, "crashed-run", []);
    const lines: string[] = [];
    const errors: string[] = [];

    await expect(
      main({
        argv: ["watch", "crashed-run", "--jsonl"],
        cwd,
        io: {
          writeLine: (line) => lines.push(line),
          writeError: (line) => errors.push(line),
        },
      }),
    ).resolves.toBe(3);

    expect(errors.join("\n")).toContain("Watch stopped: run state is unknown.");
    expect(errors.join("\n")).toContain("The event trail is empty");
    expect(lines).toEqual([]);
  });

  it("stops with a reason and exit code 2 when the run crashed", async ({ task }) => {
    const cwd = join("node_modules", ".tmp-trailstep-watch-tests", task.id);
    await rm(cwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    await writeRunEvents(cwd, "stale-run", [event("step.started", { stepId: "delegate-turn" })]);
    await writeRunTrack(cwd, "stale-run", "running", 2_147_483_646);
    const lines: string[] = [];
    const errors: string[] = [];

    await expect(
      main({
        argv: ["watch", "stale-run", "--jsonl"],
        cwd,
        io: {
          writeLine: (line) => lines.push(line),
          writeError: (line) => errors.push(line),
        },
      }),
    ).resolves.toBe(2);

    expect(errors.join("\n")).toContain("Watch stopped: run crashed.");
    expect(errors.join("\n")).toContain("No live process holds the run lock");
    // JSONL stdout stays events-only: the stop reason never pollutes it.
    expect(lines.map((line) => JSON.parse(line))).toMatchObject([{ type: "step.started" }]);
  });

  it("stops with a reason and exit code 3 when the run state is unknown", async ({ task }) => {
    const cwd = join("node_modules", ".tmp-trailstep-watch-tests", task.id);
    await rm(cwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    await writeRunEvents(cwd, "unknown-run", [
      event("step.started", { stepId: "delegate-turn" }),
      event("wait.started", {
        stepId: "delegate-turn",
        payload: { waitId: "approval", branchId: "root" },
      }),
      event("workflow.cancelRequested", { payload: { reason: "operator" } }),
    ]);
    const lines: string[] = [];
    const errors: string[] = [];

    await expect(
      main({
        argv: ["watch", "unknown-run", "--json"],
        cwd,
        io: {
          writeLine: (line) => lines.push(line),
          writeError: (line) => errors.push(line),
        },
      }),
    ).resolves.toBe(3);

    expect(errors).toEqual([]);
    expect(lines).toHaveLength(1);
    const snapshot = JSON.parse(lines[0] as string) as {
      readonly state?: string;
      readonly events?: readonly { readonly type?: string }[];
    };
    expect(snapshot.state).toBe("crashed");
    expect(snapshot.events?.map((entry) => entry.type)).toEqual([
      "step.started",
      "wait.started",
      "workflow.cancelRequested",
    ]);
  });

  it("applies the crashed exit code with --no-follow", async ({ task }) => {
    const cwd = join("node_modules", ".tmp-trailstep-watch-tests", task.id);
    await rm(cwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    await writeRunEvents(cwd, "no-follow-stale-run", [
      event("step.started", { stepId: "delegate-turn" }),
    ]);
    await writeRunTrack(cwd, "no-follow-stale-run", "running", 2_147_483_646);
    const lines: string[] = [];
    const errors: string[] = [];

    await expect(
      main({
        argv: ["watch", "no-follow-stale-run", "--jsonl", "--no-follow"],
        cwd,
        io: {
          writeLine: (line) => lines.push(line),
          writeError: (line) => errors.push(line),
        },
      }),
    ).resolves.toBe(2);

    expect(errors.join("\n")).toContain("Watch stopped: run crashed.");
    expect(lines.map((line) => JSON.parse(line))).toMatchObject([{ type: "step.started" }]);
  });

  it("applies the unknown exit code with --no-follow", async ({ task }) => {
    const cwd = join("node_modules", ".tmp-trailstep-watch-tests", task.id);
    await rm(cwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    await writeRunEvents(cwd, "no-follow-unknown-run", []);
    const errors: string[] = [];

    const lines: string[] = [];
    await expect(
      main({
        argv: ["watch", "no-follow-unknown-run", "--json", "--no-follow"],
        cwd,
        io: { writeLine: (line) => lines.push(line), writeError: (line) => errors.push(line) },
      }),
    ).resolves.toBe(3);

    expect(errors).toEqual([]);
    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0] as string)).toMatchObject({ state: "crashed", events: [] });
  });

  it("reports a bare cancellation as stale with exit code 2", async ({ task }) => {
    const cwd = join("node_modules", ".tmp-trailstep-watch-tests", task.id);
    await rm(cwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    await writeRunEvents(cwd, "cancel-requested-run", [
      event("workflow.cancelRequested", { payload: { reason: "operator" } }),
    ]);
    const lines: string[] = [];
    const errors: string[] = [];

    await expect(
      main({
        argv: ["watch", "cancel-requested-run", "--jsonl"],
        cwd,
        io: {
          writeLine: (line) => lines.push(line),
          writeError: (line) => errors.push(line),
        },
      }),
    ).resolves.toBe(2);

    expect(errors.join("\n")).toContain("Watch stopped: run crashed.");
    expect(errors.join("\n")).toContain(
      "A cancellation was requested but no terminal event has been recorded.",
    );
    expect(lines.map((line) => JSON.parse(line))).toMatchObject([
      { type: "workflow.cancelRequested" },
    ]);
  });

  it("ignores a waiting-only track snapshot and crashes without a live lock", async ({ task }) => {
    const cwd = join("node_modules", ".tmp-trailstep-watch-tests", task.id);
    await rm(cwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    await writeRunEvents(cwd, "waiting-track-run", [event("step.started", { stepId: "one" })]);
    await writeRunTrack(cwd, "waiting-track-run", "waiting");
    const errors: string[] = [];

    await expect(
      main({
        argv: ["watch", "waiting-track-run", "--jsonl"],
        cwd,
        io: { writeLine: () => undefined, writeError: (line) => errors.push(line) },
      }),
    ).resolves.toBe(2);

    expect(errors.join("\n")).toContain("Watch stopped: run crashed.");
    expect(errors.join("\n")).toContain("No live process holds the run lock");
  });

  it("skips and reports a malformed event line without crashing the watcher", async ({ task }) => {
    const cwd = join("node_modules", ".tmp-trailstep-watch-tests", task.id);
    await rm(cwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    const runDir = await writeRunEvents(cwd, "malformed-run", [
      event("step.display", { stepId: "delegate-turn", payload: { message: "Before" } }),
    ]);
    await writeRunTrack(cwd, "malformed-run");
    await writeLiveLock(cwd, "malformed-run");
    await appendFile(join(runDir, "events.jsonl"), "{not json}\n", "utf8");
    await appendFile(
      join(runDir, "events.jsonl"),
      `${JSON.stringify(event("step.progress", { payload: { message: "After" } }))}\n`,
      "utf8",
    );
    const lines: string[] = [];
    const errors: string[] = [];

    await expect(
      main({
        argv: ["watch", "malformed-run", "--jsonl", "--no-follow"],
        cwd,
        io: { writeLine: (line) => lines.push(line), writeError: (line) => errors.push(line) },
      }),
    ).resolves.toBe(0);

    expect(errors.join("\n")).toContain("Unable to parse event JSONL");
    expect(lines.map((line) => JSON.parse(line))).toMatchObject([
      { type: "step.display" },
      { type: "step.progress" },
    ]);
  });

  it("keeps --json stderr quiet while skipping a malformed event line", async ({ task }) => {
    const cwd = join("node_modules", ".tmp-trailstep-watch-tests", task.id);
    await rm(cwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    const runDir = await writeRunEvents(cwd, "malformed-json-run", [
      event("step.display", { stepId: "delegate-turn", payload: { message: "Before" } }),
    ]);
    await writeRunTrack(cwd, "malformed-json-run");
    await writeLiveLock(cwd, "malformed-json-run");
    await appendFile(join(runDir, "events.jsonl"), "{not json}\n", "utf8");
    await appendFile(
      join(runDir, "events.jsonl"),
      `${JSON.stringify(event("step.progress", { payload: { message: "After" } }))}\n`,
      "utf8",
    );
    const lines: string[] = [];
    const errors: string[] = [];

    await expect(
      main({
        argv: ["watch", "malformed-json-run", "--json", "--no-follow"],
        cwd,
        io: { writeLine: (line) => lines.push(line), writeError: (line) => errors.push(line) },
      }),
    ).resolves.toBe(0);

    expect(errors).toEqual([]);
    expect(lines).toHaveLength(1);
    const snapshot = JSON.parse(lines[0] as string) as {
      readonly events?: readonly { readonly type?: string }[];
    };
    expect(snapshot.events?.map((entry) => entry.type)).toEqual(["step.display", "step.progress"]);
  });

  it("skips and reports a line that is not a TrailStep event", async ({ task }) => {
    const cwd = join("node_modules", ".tmp-trailstep-watch-tests", task.id);
    await rm(cwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    const runDir = await writeRunEvents(cwd, "shape-run", [
      event("step.display", { stepId: "delegate-turn", payload: { message: "Before" } }),
    ]);
    await writeRunTrack(cwd, "shape-run");
    await writeLiveLock(cwd, "shape-run");
    await appendFile(
      join(runDir, "events.jsonl"),
      `${JSON.stringify({ hello: "world" })}\n`,
      "utf8",
    );
    const lines: string[] = [];
    const errors: string[] = [];

    await expect(
      main({
        argv: ["watch", "shape-run", "--jsonl", "--no-follow"],
        cwd,
        io: { writeLine: (line) => lines.push(line), writeError: (line) => errors.push(line) },
      }),
    ).resolves.toBe(0);

    expect(errors.join("\n")).toContain("Unexpected event shape");
    expect(lines.map((line) => JSON.parse(line))).toMatchObject([{ type: "step.display" }]);
  });

  it("ignores a partially-written trailing line", async ({ task }) => {
    const cwd = join("node_modules", ".tmp-trailstep-watch-tests", task.id);
    await rm(cwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    const runDir = await writeRunEvents(cwd, "partial-run", [
      event("step.display", { stepId: "delegate-turn", payload: { message: "Complete line" } }),
    ]);
    await writeRunTrack(cwd, "partial-run");
    await writeLiveLock(cwd, "partial-run");
    await appendFile(join(runDir, "events.jsonl"), '{"id":"partial"', "utf8");
    const lines: string[] = [];

    await expect(
      main({
        argv: ["watch", "partial-run", "--jsonl", "--no-follow"],
        cwd,
        io: { writeLine: (line) => lines.push(line), writeError: () => undefined },
      }),
    ).resolves.toBe(0);

    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0] as string)).toMatchObject({
      type: "step.display",
      payload: { message: "Complete line" },
    });
  });
});

describe("watch command project scope", () => {
  it("finds a run at the project root from a nested directory (AS5-1)", async ({ task }) => {
    const root = join("node_modules", ".tmp-trailstep-watch-tests", `${task.id}-project-scope`);
    const cwd = join(root, "packages", "sub");
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    await mkdir(cwd, { recursive: true });
    await markProjectRoot(root);
    await writeRunEvents(root, "nested-run", [
      event("workflow.completed", { payload: { output: { ok: true } } }),
    ]);
    const lines: string[] = [];

    await expect(
      main({
        argv: ["watch", "nested-run", "--no-follow"],
        cwd,
        io: { writeLine: (line) => lines.push(line), writeError: () => undefined },
      }),
    ).resolves.toBe(0);

    expect(lines.join("\n")).toContain("Workflow completed");
  });
});
