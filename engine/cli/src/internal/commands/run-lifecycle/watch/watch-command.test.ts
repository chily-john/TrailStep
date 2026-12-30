import { appendFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";

import type { authoring } from "@trailstep/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { main } from "../../../../index.js";
import { markProjectRoot } from "../../../../test-support/project-root-fixture.js";

type Event<TPayload extends Record<string, unknown> = Record<string, unknown>> =
  authoring.Event<TPayload>;

const observedSleeps = vi.hoisted(() => [] as number[]);
const watchReadSeam = vi.hoisted(() => ({
  afterReadRunLock: undefined as (() => void | Promise<void>) | undefined,
  afterReadTrail: undefined as (() => void | Promise<void>) | undefined,
}));
vi.mock("@trailstep/core", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@trailstep/core")>();
  return {
    ...actual,
    readRunLock: async (...args: Parameters<typeof actual.readRunLock>) => {
      const result = await actual.readRunLock(...args);
      await watchReadSeam.afterReadRunLock?.();
      return result;
    },
    readWatchRunEventsSince: async (...args: Parameters<typeof actual.readWatchRunEventsSince>) => {
      const result = await actual.readWatchRunEventsSince(...args);
      await watchReadSeam.afterReadTrail?.();
      return result;
    },
  };
});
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
    ): Promise<void> => {
      observedSleeps.push(ms);
      return new Promise<void>((resolve, reject) => {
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
      });
    },
  };
});
const realSetTimeout = globalThis.setTimeout;
const tempDirs: string[] = [];

afterEach(async () => {
  vi.useRealTimers();
  observedSleeps.length = 0;
  watchReadSeam.afterReadRunLock = undefined;
  watchReadSeam.afterReadTrail = undefined;
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) {
      await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  }
});

async function tempCwd(prefix = "trailstep-watch-test-"): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function useFakeClock(now = 0): void {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  vi.setSystemTime(now);
}

function event(
  type: Event["type"],
  options: { readonly stepId?: string; readonly payload?: Record<string, unknown> } = {},
): Event {
  return {
    id: `${type}-${options.stepId ?? "workflow"}-${Math.random().toString(36).slice(2)}`,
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
    events.length === 0 ? "" : `${events.map((item) => JSON.stringify(item)).join("\n")}\n`,
    "utf8",
  );
  return runDir;
}

async function appendRunEvent(cwd: string, runName: string, item: Event): Promise<void> {
  await appendFile(
    join(cwd, ".trailstep", "runs", runName, "events.jsonl"),
    `${JSON.stringify(item)}\n`,
    "utf8",
  );
}

async function writeLock(cwd: string, runName: string, pid: number = process.pid): Promise<void> {
  await writeFile(
    join(cwd, ".trailstep", "runs", runName, "run.lock"),
    JSON.stringify({
      schemaVersion: 1,
      runId: runName,
      pid,
      startedAt: "2024-01-01T00:00:00.000Z",
      lastHeartbeatAt: "2024-01-01T00:00:00.000Z",
      nonce: `watch-lock-${runName}`,
    }),
    "utf8",
  );
}

interface CapturedMain {
  readonly code: number;
  readonly lines: readonly string[];
  readonly errors: readonly string[];
}

async function runWatch(
  cwd: string,
  argv: readonly string[],
  options: {
    readonly env?: Record<string, string | undefined>;
    readonly signal?: AbortSignal;
  } = {},
): Promise<CapturedMain> {
  const lines: string[] = [];
  const errors: string[] = [];
  const code = await main({
    argv: ["watch", ...argv],
    cwd,
    ...(options.env === undefined ? {} : { env: options.env }),
    ...(options.signal === undefined ? {} : { signal: options.signal }),
    io: { writeLine: (line) => lines.push(line), writeError: (line) => errors.push(line) },
  });
  return { code, lines, errors };
}

function jsonLines(lines: readonly string[]): Record<string, unknown>[] {
  return lines
    .filter((line) => line.trim().length > 0)
    .map((line) => JSON.parse(line) as Record<string, unknown>);
}

function singleJson(lines: readonly string[]): Record<string, unknown> {
  const parsed = jsonLines(lines);
  expect(parsed).toHaveLength(1);
  return parsed[0] as Record<string, unknown>;
}

function byteLength(text: string): number {
  return Buffer.byteLength(text, "utf8");
}

async function cursorFileFor(cwd: string, runName: string): Promise<string> {
  return join(cwd, ".trailstep", "mcp", ".cursor", `${basename(runName)}.json`);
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

interface Tracked<T> {
  readonly promise: Promise<T>;
  isSettled(): boolean;
  value(): T;
}

function track<T>(promise: Promise<T>): Tracked<T> {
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
  return {
    promise,
    isSettled: () => settled,
    value: () => {
      if (failure !== undefined) {
        throw failure;
      }
      return value as T;
    },
  };
}

async function driveFakeTimersUntilSettled<T>(
  tracked: Tracked<T>,
  stepMs = 50,
  maxSteps = 4_000,
): Promise<T> {
  for (let step = 0; step < maxSteps && !tracked.isSettled(); step += 1) {
    await new Promise<void>((resolve) => realSetTimeout(resolve, 0));
    if (tracked.isSettled()) break;
    if (vi.getTimerCount() > 0) {
      await vi.advanceTimersByTimeAsync(stepMs);
    }
  }
  if (!tracked.isSettled()) {
    throw new Error("fake timers did not settle watch within the step budget");
  }
  return tracked.value();
}

async function driveFakeTimersSteps(tracked: Tracked<unknown>, steps: number): Promise<void> {
  for (let step = 0; step < steps; step += 1) {
    if (tracked.isSettled()) return;
    for (let attempt = 0; attempt < 200; attempt += 1) {
      if (tracked.isSettled() || vi.getTimerCount() > 0) break;
      await new Promise<void>((resolve) => realSetTimeout(resolve, 0));
    }
    if (tracked.isSettled()) return;
    if (vi.getTimerCount() > 0) {
      await vi.advanceTimersByTimeAsync(50);
    }
  }
}

describe("watch budgets and stop semantics", () => {
  it("honours the omitted 240 minute default and explicit short/long budgets without a 25 s clamp", async () => {
    const cwd = await tempCwd();
    await writeRunEvents(cwd, "done-run", [
      event("workflow.completed", { payload: { output: 1 } }),
    ]);

    const defaults = singleJson((await runWatch(cwd, ["done-run", "--json"])).lines);
    expect(defaults.requestedWaitMs).toBe(14_400_000);
    expect(defaults.effectiveWaitMs).toBe(14_400_000);

    const short = singleJson(
      (await runWatch(cwd, ["done-run", "--json", "--max-wait-ms", "5000"])).lines,
    );
    expect(short.requestedWaitMs).toBe(5000);
    expect(short.effectiveWaitMs).toBe(5000);

    const long = singleJson(
      (await runWatch(cwd, ["done-run", "--json", "--max-wait-ms", "600000"])).lines,
    );
    expect(long.requestedWaitMs).toBe(600_000);
    expect(long.effectiveWaitMs).toBe(600_000);

    observedSleeps.length = 0;
    const singleShot = await runWatch(cwd, ["done-run", "--json", "--max-wait-ms", "0"]);
    const parsed = singleJson(singleShot.lines);
    expect(parsed.requestedWaitMs).toBe(0);
    expect(parsed.effectiveWaitMs).toBe(0);
    expect(parsed.timedOut).toBe(false);
    expect(observedSleeps).toEqual([]);

    observedSleeps.length = 0;
    const noFollow = await runWatch(cwd, ["done-run", "--json", "--no-follow"]);
    const noFollowParsed = singleJson(noFollow.lines);
    expect(noFollowParsed.requestedWaitMs).toBe(0);
    expect(noFollowParsed.effectiveWaitMs).toBe(0);
    expect(observedSleeps).toEqual([]);
  });

  it("returns immediately for waiting in attention mode with waits[] and no timeout", async () => {
    const cwd = await tempCwd();
    await writeRunEvents(cwd, "waiting-run", [
      event("wait.started", {
        stepId: "approve-step",
        payload: {
          waitId: "approval",
          branchId: "branch-a",
          message: "Approve?",
          artifactPaths: { answerFile: "waits/approval.answer.json" },
        },
      }),
    ]);
    observedSleeps.length = 0;
    const captured = await runWatch(cwd, ["waiting-run", "--json", "--max-wait-ms", "5000"]);
    expect(captured.code).toBe(0);
    expect(captured.errors).toEqual([]);
    expect(observedSleeps).toEqual([]);
    const payload = singleJson(captured.lines);
    expect(payload).toMatchObject({
      state: "waiting",
      runId: "waiting-run",
      timedOut: false,
      sinceCursor: 0,
      requestedWaitMs: 5000,
      effectiveWaitMs: 5000,
      lastEventType: "wait.started",
      step: "approve-step",
    });
    expect(payload.waits).toEqual([
      {
        waitId: "approval",
        stepId: "approve-step",
        branchId: "branch-a",
        question: "Approve?",
        answerFile: "waits/approval.answer.json",
      },
    ]);
    expect("header" in payload).toBe(false);
    expect("events" in payload).toBe(false);
  });

  it("never returns merely because new events arrive in attention mode", async () => {
    const cwd = await tempCwd();
    await writeRunEvents(cwd, "live-run", [event("workflow.started")]);
    await writeLock(cwd, "live-run");
    useFakeClock();
    const tracked = track(runWatch(cwd, ["live-run", "--json", "--max-wait-ms", "5000"]));
    await waitForFakeTimerScheduled();
    await appendRunEvent(cwd, "live-run", event("step.started", { stepId: "step-1" }));
    await appendRunEvent(
      cwd,
      "live-run",
      event("step.display", { stepId: "step-1", payload: { message: "progress" } }),
    );
    await driveFakeTimersSteps(tracked, 4);
    expect(tracked.isSettled()).toBe(false);
    await appendRunEvent(cwd, "live-run", event("workflow.completed", { payload: { output: 7 } }));
    const captured = await driveFakeTimersUntilSettled(tracked);
    expect(captured.code).toBe(0);
    const payload = singleJson(captured.lines);
    expect(payload.state).toBe("terminal");
    expect(payload.output).toBe(7);
    expect(payload.timedOut).toBe(false);
  });

  it("waitFor terminal blocks through waiting and new events until terminal", async () => {
    const cwd = await tempCwd();
    await writeRunEvents(cwd, "terminal-wait-run", [event("workflow.started")]);
    await writeLock(cwd, "terminal-wait-run");
    useFakeClock();
    const tracked = track(
      runWatch(cwd, [
        "terminal-wait-run",
        "--json",
        "--wait-for",
        "terminal",
        "--max-wait-ms",
        "2000",
      ]),
    );
    await waitForFakeTimerScheduled();
    await appendRunEvent(
      cwd,
      "terminal-wait-run",
      event("wait.started", {
        stepId: "ask",
        payload: { waitId: "approval", message: "Approve?" },
      }),
    );
    await appendRunEvent(cwd, "terminal-wait-run", event("step.progress", { stepId: "ask" }));
    await driveFakeTimersSteps(tracked, 4);
    expect(tracked.isSettled()).toBe(false);
    await appendRunEvent(cwd, "terminal-wait-run", event("workflow.completed"));
    const captured = await driveFakeTimersUntilSettled(tracked);
    expect(captured.code).toBe(0);
    const payload = singleJson(captured.lines);
    expect(payload.state).toBe("terminal");
    expect(payload.timedOut).toBe(false);
  });

  it("timeout while waiting under waitFor terminal returns a waiting snapshot with timedOut true", async () => {
    const cwd = await tempCwd();
    await writeRunEvents(cwd, "waiting-terminal", [
      event("workflow.started"),
      event("wait.started", { stepId: "ask", payload: { waitId: "approval" } }),
    ]);
    await writeLock(cwd, "waiting-terminal");
    useFakeClock();
    const tracked = track(
      runWatch(cwd, [
        "waiting-terminal",
        "--json",
        "--wait-for",
        "terminal",
        "--max-wait-ms",
        "300",
      ]),
    );
    const captured = await driveFakeTimersUntilSettled(tracked, 50);
    expect(Date.now()).toBe(300);
    expect(captured.code).toBe(0);
    const payload = singleJson(captured.lines);
    expect(payload).toMatchObject({
      state: "waiting",
      timedOut: true,
      requestedWaitMs: 300,
      effectiveWaitMs: 300,
    });
    expect(payload.waits).toEqual([{ waitId: "approval", branchId: "root", stepId: "ask" }]);
  });

  it("attention mode stops on a waiting state that appears mid-call", async () => {
    const cwd = await tempCwd();
    await writeRunEvents(cwd, "become-waiting", [event("workflow.started")]);
    await writeLock(cwd, "become-waiting");
    useFakeClock();
    const tracked = track(runWatch(cwd, ["become-waiting", "--json", "--max-wait-ms", "3000"]));
    await waitForFakeTimerScheduled();
    await appendRunEvent(
      cwd,
      "become-waiting",
      event("wait.started", { stepId: "ask", payload: { waitId: "approval" } }),
    );
    const captured = await driveFakeTimersUntilSettled(tracked);
    expect(Date.now()).toBeLessThan(3000);
    const payload = singleJson(captured.lines);
    expect(payload.state).toBe("waiting");
    expect(payload.timedOut).toBe(false);
  });

  it("handles terminal output, failure, and cancelled cases", async () => {
    const cwd = await tempCwd();
    await writeRunEvents(cwd, "completed", [
      event("workflow.completed", { payload: { output: { ok: true } } }),
    ]);
    await writeRunEvents(cwd, "failed", [
      event("workflow.failed", {
        payload: {
          failure: { code: "step_failed", message: "boom", details: { x: 1 } },
          message: "top",
        },
      }),
    ]);
    await writeRunEvents(cwd, "cancelled", [
      event("workflow.cancelled", { payload: { reason: "operator" } }),
    ]);
    await writeRunEvents(cwd, "cancelled-failure", [
      event("workflow.cancelled", {
        payload: { failure: { code: "operator_cancel", message: "stopped" } },
      }),
    ]);

    const completed = singleJson(
      (await runWatch(cwd, ["completed", "--json", "--max-wait-ms", "0"])).lines,
    );
    expect(completed).toMatchObject({ state: "terminal", output: { ok: true } });
    expect(completed.failure).toBeUndefined();

    const failed = singleJson(
      (await runWatch(cwd, ["failed", "--json", "--max-wait-ms", "0"])).lines,
    );
    expect(failed).toMatchObject({
      state: "terminal",
      failure: { code: "step_failed", message: "boom", details: { x: 1 } },
    });
    expect(failed.output).toBeUndefined();

    const cancelled = singleJson(
      (await runWatch(cwd, ["cancelled", "--json", "--max-wait-ms", "0"])).lines,
    );
    expect(cancelled.state).toBe("terminal");
    expect("output" in cancelled).toBe(false);
    expect("failure" in cancelled).toBe(false);

    const cancelledFailure = singleJson(
      (await runWatch(cwd, ["cancelled-failure", "--json", "--max-wait-ms", "0"])).lines,
    );
    expect(cancelledFailure).toMatchObject({
      state: "terminal",
      failure: { code: "operator_cancel", message: "stopped" },
    });
  });

  it("reports blocked terminal output truthfully in JSON and human modes", async () => {
    const cwd = await tempCwd();
    await writeRunEvents(cwd, "blocked", [
      event("workflow.completed", {
        payload: {
          output: { status: "blocked", summary: "Agent cell exceeded maxTurns." },
        },
      }),
    ]);

    const machine = singleJson((await runWatch(cwd, ["blocked", "--json", "--no-follow"])).lines);
    expect(machine).toMatchObject({
      state: "terminal",
      output: { status: "blocked", summary: "Agent cell exceeded maxTurns." },
    });

    const human = await runWatch(cwd, ["blocked", "--no-follow"]);
    expect(human.code).toBe(0);
    const humanOutput = human.lines.join("\n");
    expect(humanOutput).toContain("! Workflow blocked: Agent cell exceeded maxTurns.");
    expect(humanOutput).not.toContain("Workflow completed");
    expect(humanOutput).not.toContain("✓ Workflow completed");

    const verbose = await runWatch(cwd, [
      "blocked",
      "--verbosity",
      "full",
      "--no-follow",
      "--since",
      "beginning",
    ]);
    expect(verbose.code).toBe(0);
    const verboseOutput = verbose.lines.join("\n");
    expect(verboseOutput).toContain("! Workflow blocked: Agent cell exceeded maxTurns.");
    expect(verboseOutput).not.toContain("Workflow completed");
  });

  it("classifies started, in-progress, crashed, and unknown states with script-visible exit codes", async () => {
    const cwd = await tempCwd();
    await writeRunEvents(cwd, "started", []);
    await writeLock(cwd, "started");
    await writeRunEvents(cwd, "in-progress", [
      event("workflow.started"),
      event("step.started", { stepId: "step-1" }),
    ]);
    await writeLock(cwd, "in-progress");
    await writeRunEvents(cwd, "crashed-empty", []);
    await writeRunEvents(cwd, "stale", [event("workflow.started")]);
    await writeRunEvents(cwd, "unknown", [
      event("workflow.started"),
      event("wait.started", { stepId: "ask", payload: { waitId: "approval" } }),
      event("workflow.cancelRequested", { payload: { reason: "operator" } }),
    ]);

    const started = singleJson(
      (await runWatch(cwd, ["started", "--json", "--max-wait-ms", "0"])).lines,
    );
    expect(started.state).toBe("started");
    expect(started.crash).toBeUndefined();
    expect(started.lastEventType).toBeUndefined();
    expect(started.step).toBeUndefined();

    const inProgress = singleJson(
      (await runWatch(cwd, ["in-progress", "--json", "--max-wait-ms", "0"])).lines,
    );
    expect(inProgress).toMatchObject({
      state: "in-progress",
      lastEventType: "step.started",
      step: "step-1",
    });

    const emptyCrash = await runWatch(cwd, ["crashed-empty", "--json", "--no-follow"]);
    expect(emptyCrash.code).toBe(2);
    expect(emptyCrash.errors).toEqual([]);
    const emptyCrashPayload = singleJson(emptyCrash.lines);
    expect(emptyCrashPayload.state).toBe("crashed");
    expect(emptyCrashPayload.state).not.toBe("started");
    expect(emptyCrashPayload.crash).toEqual({
      code: "no-live-process",
      reason: "No live process holds the run lock and no terminal event was recorded.",
    });

    const stale = await runWatch(cwd, ["stale", "--json"]);
    expect(stale.code).toBe(2);
    const stalePayload = singleJson(stale.lines);
    expect(stalePayload).toMatchObject({
      state: "crashed",
      crash: { code: "no-live-process" },
    });

    const deadPid = 2_147_483_646;
    await writeRunEvents(cwd, "stale-dead-lock", [event("workflow.started")]);
    await writeLock(cwd, "stale-dead-lock", deadPid);
    const deadLock = await runWatch(cwd, ["stale-dead-lock", "--json", "--no-follow"]);
    expect(deadLock.code).toBe(2);
    expect(singleJson(deadLock.lines).crash).toEqual({
      code: "no-live-process",
      reason: "No live process holds the run lock and no terminal event was recorded.",
      ownerPid: deadPid,
      ownerAlive: false,
    });
    const deadLockHuman = await runWatch(cwd, ["stale-dead-lock", "--no-follow"]);
    expect(deadLockHuman.code).toBe(2);
    expect(deadLockHuman.errors.join("\n")).toContain(`run.lock owner pid ${deadPid} is not alive`);

    const unknown = await runWatch(cwd, ["unknown", "--json"]);
    expect(unknown.code).toBe(3);
    expect(unknown.errors).toEqual([]);
    const unknownPayload = singleJson(unknown.lines);
    expect(unknownPayload).toMatchObject({
      state: "crashed",
      crash: { code: "unknown-run-state" },
    });
    expect(
      String(unknownPayload.crash && (unknownPayload.crash as { reason: string }).reason),
    ).toContain("Cancellation was requested");
  });

  it("returns a structured not-found error and exit 1 for a missing run", async () => {
    const cwd = await tempCwd();
    const captured = await runWatch(cwd, ["missing-run", "--json"]);
    expect(captured.code).toBe(1);
    expect(captured.lines).toEqual([]);
    expect(captured.errors).toHaveLength(1);
    const payload = JSON.parse(captured.errors[0] as string) as {
      error?: { code?: string; message?: string };
    };
    expect(payload.error?.code).toBe("run_not_found");
    expect(payload.error?.message).toContain("Run not found or unreadable: missing-run");
  });

  it("settles as crashed when the lock disappears or its owner dies mid-watch", async () => {
    const cwd = await tempCwd();
    const runDir = await writeRunEvents(cwd, "lock-lost", [
      event("step.started", { stepId: "one" }),
    ]);
    await writeLock(cwd, "lock-lost");
    useFakeClock();
    const tracked = track(runWatch(cwd, ["lock-lost", "--json", "--max-wait-ms", "5000"]));
    await waitForFakeTimerScheduled();
    await rm(join(runDir, "run.lock"), { force: true });
    const captured = await driveFakeTimersUntilSettled(tracked);
    expect(captured.code).toBe(2);
    expect(singleJson(captured.lines).state).toBe("crashed");
  });

  it("reports a track-only eventless run as crashed, not started, and fails on a vanished run", async () => {
    const cwd = await tempCwd();
    await mkdir(join(cwd, ".trailstep", "runs", "track-only"), { recursive: true });
    const captured = await runWatch(cwd, ["track-only", "--json", "--no-follow"]);
    expect(captured.code).toBe(2);
    expect(singleJson(captured.lines)).toMatchObject({
      state: "crashed",
      crash: { code: "no-live-process" },
    });

    const runDir = await writeRunEvents(cwd, "vanishing", [
      event("step.started", { stepId: "one" }),
    ]);
    await writeLock(cwd, "vanishing");
    useFakeClock();
    const tracked = track(runWatch(cwd, ["vanishing", "--json", "--max-wait-ms", "5000"]));
    await waitForFakeTimerScheduled();
    await rm(runDir, { recursive: true, force: true });
    const vanished = await driveFakeTimersUntilSettled(tracked);
    expect(vanished.code).toBe(1);
    const errorPayload = JSON.parse(vanished.errors[0] as string) as {
      error?: { code?: string; message?: string };
    };
    expect(errorPayload.error?.code).toBe("run_not_found");
    expect(errorPayload.error?.message).toContain("Run not found or unreadable: vanishing");
  });

  it("aborts with a clean final snapshot on the caller signal", async () => {
    const cwd = await tempCwd();
    await writeRunEvents(cwd, "abort-run", [
      event("workflow.started"),
      event("step.started", { stepId: "step-1" }),
    ]);
    await writeLock(cwd, "abort-run");
    useFakeClock();
    const controller = new AbortController();
    const tracked = track(
      runWatch(cwd, ["abort-run", "--json", "--max-wait-ms", "5000"], {
        signal: controller.signal,
      }),
    );
    await waitForFakeTimerScheduled();
    controller.abort();
    const captured = await driveFakeTimersUntilSettled(tracked);
    expect(captured.code).toBe(0);
    expect(captured.errors).toEqual([]);
    const payload = singleJson(captured.lines);
    expect(payload).toMatchObject({
      state: "in-progress",
      timedOut: false,
      requestedWaitMs: 5000,
      effectiveWaitMs: 5000,
    });
    const cursorFile = await cursorFileFor(cwd, "abort-run");
    expect(JSON.parse(await readFile(cursorFile, "utf8"))).toMatchObject({
      cursor: payload.cursor,
    });
  });
});

describe("watch snapshot read interleavings (OI-021)", () => {
  it("reports terminal, not crashed, when finish appends and releases the lock mid-read", async () => {
    const cwd = await tempCwd();
    const runDir = await writeRunEvents(cwd, "finish-race", [
      event("workflow.started"),
      event("step.started", { stepId: "step-1" }),
    ]);
    await writeLock(cwd, "finish-race");
    let fired = false;
    const finish = async (): Promise<void> => {
      if (fired) return;
      fired = true;
      await appendRunEvent(
        cwd,
        "finish-race",
        event("workflow.completed", { payload: { output: { ok: true } } }),
      );
      await rm(join(runDir, "run.lock"), { force: true });
    };
    watchReadSeam.afterReadRunLock = finish;
    watchReadSeam.afterReadTrail = finish;

    const captured = await runWatch(cwd, ["finish-race", "--json", "--no-follow"]);
    expect(captured.code).toBe(0);
    const payload = singleJson(captured.lines);
    expect(payload.state).toBe("terminal");
    expect(payload.output).toEqual({ ok: true });
  });

  it("keeps an acquisition resume from being misread as crashed", async () => {
    const cwd = await tempCwd();
    await writeRunEvents(cwd, "resume-race", [
      event("workflow.started"),
      event("wait.started", { stepId: "ask", payload: { waitId: "approval" } }),
    ]);
    let fired = false;
    const acquire = async (): Promise<void> => {
      if (fired) return;
      fired = true;
      await writeLock(cwd, "resume-race");
      await appendRunEvent(cwd, "resume-race", event("workflow.resumed"));
    };
    watchReadSeam.afterReadRunLock = acquire;
    watchReadSeam.afterReadTrail = acquire;

    const captured = await runWatch(cwd, [
      "resume-race",
      "--json",
      "--no-follow",
      "--wait-for",
      "terminal",
    ]);
    expect(captured.code).toBe(0);
    expect(singleJson(captured.lines).state).toBe("in-progress");
  });

  it("keeps cancellation-on-parked acquisition from being misread as crashed", async () => {
    const cwd = await tempCwd();
    await writeRunEvents(cwd, "cancel-parked-race", [
      event("workflow.started"),
      event("wait.started", { stepId: "ask", payload: { waitId: "approval" } }),
    ]);
    let fired = false;
    const acquire = async (): Promise<void> => {
      if (fired) return;
      fired = true;
      await writeLock(cwd, "cancel-parked-race");
      await appendRunEvent(cwd, "cancel-parked-race", event("workflow.cancelRequested"));
    };
    watchReadSeam.afterReadRunLock = acquire;
    watchReadSeam.afterReadTrail = acquire;

    const captured = await runWatch(cwd, ["cancel-parked-race", "--json", "--no-follow"]);
    expect(captured.code).toBe(0);
    expect(singleJson(captured.lines).state).toBe("in-progress");
  });

  it("resyncs confirmation when a terminal event lands after the first trail read", async () => {
    const cwd = await tempCwd();
    await writeRunEvents(cwd, "confirm-resync", [
      event("workflow.started"),
      event("step.started", { stepId: "step-1" }),
    ]);
    watchReadSeam.afterReadTrail = async () => {
      watchReadSeam.afterReadTrail = undefined;
      await appendRunEvent(cwd, "confirm-resync", event("workflow.completed"));
    };

    const captured = await runWatch(cwd, ["confirm-resync", "--json", "--no-follow"]);
    expect(captured.code).toBe(0);
    expect(singleJson(captured.lines).state).toBe("terminal");
  });
});

describe("watch verbosity, digests, and raw lines", () => {
  it("brief is the machine default and has no header, events, digest, lines, or truncated", async () => {
    const cwd = await tempCwd();
    await writeRunEvents(cwd, "brief-run", [
      event("workflow.started"),
      event("step.started", { stepId: "step-1" }),
      event("step.display", { stepId: "step-1", payload: { message: "hello" } }),
    ]);
    await writeLock(cwd, "brief-run");
    const payload = singleJson(
      (await runWatch(cwd, ["brief-run", "--json", "--max-wait-ms", "0"])).lines,
    );
    expect(payload).toEqual({
      state: "in-progress",
      runId: "brief-run",
      sinceCursor: 0,
      cursor: expect.any(Number),
      timedOut: false,
      lastEventType: "step.display",
      step: "step-1",
      requestedWaitMs: 0,
      effectiveWaitMs: 0,
    });
    expect("header" in payload).toBe(false);
    expect("events" in payload).toBe(false);
    expect("digest" in payload).toBe(false);
    expect("lines" in payload).toBe(false);
    expect("truncated" in payload).toBe(false);
  });

  it("normal returns a bounded transition/message digest and truncation flag", async () => {
    const cwd = await tempCwd();
    const smallEvents = [
      event("workflow.started"),
      event("step.display", { stepId: "step-1", payload: { message: "visible" } }),
    ];
    await writeRunEvents(cwd, "normal-small", smallEvents);
    await writeLock(cwd, "normal-small");
    const smallBytes = byteLength(
      `${smallEvents.map((item) => JSON.stringify(item)).join("\n")}\n`,
    );
    const small = singleJson(
      (
        await runWatch(cwd, [
          "normal-small",
          "--json",
          "--verbosity",
          "normal",
          "--max-wait-ms",
          "0",
        ])
      ).lines,
    );
    expect(small.truncated).toBe(false);
    expect(small.digest).toEqual([
      { type: "workflow.started" },
      { type: "step.display", stepId: "step-1", message: "visible" },
    ]);
    expect(small.cursor).toBe(smallBytes);
    expect(small.lines).toBeUndefined();
    expect("header" in small).toBe(false);

    await writeRunEvents(
      cwd,
      "normal-many",
      Array.from({ length: 60 }, (_, index) =>
        event("step.progress", { stepId: "step-1", payload: { message: `p${index}` } }),
      ),
    );
    await writeLock(cwd, "normal-many");
    const many = singleJson(
      (
        await runWatch(cwd, [
          "normal-many",
          "--json",
          "--verbosity",
          "normal",
          "--max-wait-ms",
          "0",
        ])
      ).lines,
    );
    expect((many.digest as unknown[]).length).toBe(50);
    expect(many.truncated).toBe(true);
    expect(many.cursor).toBeGreaterThan(smallBytes);
    expect(many.lines).toBeUndefined();
  });

  it("caps per-entry normal digest messages with a truncation marker", async () => {
    const cwd = await tempCwd();
    const longMessage = "x".repeat(5000);
    await writeRunEvents(cwd, "normal-long", [
      event("workflow.started"),
      event("step.display", { stepId: "step-1", payload: { message: longMessage } }),
    ]);
    await writeLock(cwd, "normal-long");
    const result = singleJson(
      (
        await runWatch(cwd, [
          "normal-long",
          "--json",
          "--verbosity",
          "normal",
          "--max-wait-ms",
          "0",
        ])
      ).lines,
    );
    expect(result.state).toBe("in-progress");
    const digest = result.digest as {
      readonly type?: string;
      readonly stepId?: string;
      readonly message?: string;
    }[];
    expect(digest).toHaveLength(2);
    expect(digest[0]).toEqual({ type: "workflow.started" });
    expect(digest[1]?.type).toBe("step.display");
    expect(digest[1]?.stepId).toBe("step-1");
    expect((digest[1]?.message ?? "").length).toBeLessThanOrEqual(200);
    expect(digest[1]?.message).toBe(`${longMessage.slice(0, 197)}...`);
    expect(byteLength(JSON.stringify(result))).toBeLessThan(1000);
  });

  it("normal deduplicates repeated display/transition messages and does not repeat terminal output summaries", async () => {
    const cwd = await tempCwd();
    const taskText = `Delegating: ${`analyze the long task description `.repeat(20)}`;
    const completionText =
      "Delegate completed: Replied with exactly: OK\nTurns: 1; questions asked: 0\nOK";
    await writeRunEvents(cwd, "normal-dedupe", [
      event("workflow.started"),
      event("branch.statusChanged"),
      event("step.started", { stepId: "initialize-delegate" }),
      event("step.display", { stepId: "initialize-delegate", payload: { message: taskText } }),
      event("step.progress", {
        stepId: "initialize-delegate",
        payload: { message: "Initialized delegate memory" },
      }),
      event("step.completed", { stepId: "initialize-delegate" }),
      event("step.started", { stepId: "delegate-turn" }),
      event("step.display", { stepId: "delegate-turn", payload: { message: taskText } }),
      event("step.progress", {
        stepId: "delegate-turn",
        payload: { message: "agent delegateAgent via pi" },
      }),
      event("agent.promptSent", { stepId: "delegate-turn" }),
      event("step.completed", { stepId: "delegate-turn" }),
      event("step.display", {
        stepId: "delegate-turn",
        payload: { message: "Replied with exactly: OK" },
      }),
      event("step.progress", {
        stepId: "delegate-turn",
        payload: { message: "Updated delegate memory" },
      }),
      event("branch.statusChanged", { payload: { message: completionText } }),
      event("workflow.completed", {
        payload: {
          message: completionText,
          output: { status: "completed", result: "OK", turns: 1 },
        },
      }),
    ]);
    await writeLock(cwd, "normal-dedupe");
    const result = singleJson(
      (
        await runWatch(cwd, [
          "normal-dedupe",
          "--json",
          "--verbosity",
          "normal",
          "--max-wait-ms",
          "0",
        ])
      ).lines,
    );
    expect(result.state).toBe("terminal");
    expect(result.lastEventType).toBe("workflow.completed");
    expect(result.step).toBe("delegate-turn");
    expect(result.output).toEqual({ status: "completed", result: "OK", turns: 1 });

    const digest = result.digest as {
      readonly type?: string;
      readonly stepId?: string;
      readonly message?: string;
    }[];
    expect(digest.map((entry) => entry.type)).toEqual([
      "workflow.started",
      "branch.statusChanged",
      "step.started",
      "step.display",
      "step.progress",
      "step.completed",
      "step.started",
      "step.display",
      "step.progress",
      "agent.promptSent",
      "step.completed",
      "step.display",
      "step.progress",
      "branch.statusChanged",
      "workflow.completed",
    ]);
    expect(
      digest.find(
        (entry) => entry.type === "step.display" && entry.stepId === "initialize-delegate",
      ),
    ).toEqual({
      type: "step.display",
      stepId: "initialize-delegate",
      message: `${taskText.slice(0, 197)}...`,
    });
    expect(
      digest.find((entry) => entry.type === "step.display" && entry.stepId === "delegate-turn"),
    ).toEqual({ type: "step.display", stepId: "delegate-turn" });
    expect(digest.filter((entry) => entry.type === "branch.statusChanged")).toEqual([
      { type: "branch.statusChanged" },
      { type: "branch.statusChanged" },
    ]);
    expect(digest.find((entry) => entry.message === "Replied with exactly: OK")).toEqual({
      type: "step.display",
      stepId: "delegate-turn",
      message: "Replied with exactly: OK",
    });
    expect(digest.at(-1)).toEqual({ type: "workflow.completed" });

    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain(taskText.slice(0, 201));
    expect(serialized).not.toContain(JSON.stringify(completionText).slice(1, -1));
    expect(byteLength(serialized)).toBeLessThan(4000);
  });

  it("normal dedupes raw messages rather than capped prefixes", async () => {
    const cwd = await tempCwd();
    const sharedPrefix = "x".repeat(197);
    const firstMessage = `${sharedPrefix}-first`;
    const secondMessage = `${sharedPrefix}-second`;
    await writeRunEvents(cwd, "normal-raw-dedupe", [
      event("step.progress", { stepId: "step-1", payload: { message: firstMessage } }),
      event("step.progress", { stepId: "step-1", payload: { message: secondMessage } }),
    ]);
    await writeLock(cwd, "normal-raw-dedupe");
    const result = singleJson(
      (
        await runWatch(cwd, [
          "normal-raw-dedupe",
          "--json",
          "--verbosity",
          "normal",
          "--max-wait-ms",
          "0",
        ])
      ).lines,
    );
    const digest = result.digest as {
      readonly type?: string;
      readonly message?: string;
    }[];
    expect(digest).toHaveLength(2);
    expect(digest.map((entry) => entry.message)).toEqual([
      `${sharedPrefix.slice(0, 197)}...`,
      `${sharedPrefix.slice(0, 197)}...`,
    ]);
  });

  it("normal suppresses only the current terminal completion message", async () => {
    const cwd = await tempCwd();
    const earlierMessage = "earlier cycle completion";
    const currentMessage = "current cycle completion";
    await writeRunEvents(cwd, "normal-reopened", [
      event("workflow.started"),
      event("workflow.completed", {
        payload: { message: earlierMessage, output: { cycle: 1 } },
      }),
      event("workflow.resumed"),
      event("workflow.completed", {
        payload: { message: currentMessage, output: { cycle: 2 } },
      }),
    ]);
    await writeLock(cwd, "normal-reopened");
    const result = singleJson(
      (
        await runWatch(cwd, [
          "normal-reopened",
          "--json",
          "--verbosity",
          "normal",
          "--max-wait-ms",
          "0",
        ])
      ).lines,
    );
    expect(result.state).toBe("terminal");
    expect(result.output).toEqual({ cycle: 2 });
    const digest = result.digest as {
      readonly type?: string;
      readonly message?: string;
    }[];
    expect(digest).toEqual([
      { type: "workflow.started" },
      { type: "workflow.completed", message: earlierMessage },
      { type: "workflow.resumed" },
      { type: "workflow.completed" },
    ]);
  });

  it("normal deduplicates an identical earlier completion message and suppresses the terminal one", async () => {
    const cwd = await tempCwd();
    const identicalMessage = "same completion text both cycles";
    await writeRunEvents(cwd, "normal-reopened-identical", [
      event("workflow.started"),
      event("workflow.completed", {
        payload: { message: identicalMessage, output: { cycle: 1 } },
      }),
      event("workflow.resumed"),
      event("workflow.completed", {
        payload: { message: identicalMessage, output: { cycle: 2 } },
      }),
    ]);
    await writeLock(cwd, "normal-reopened-identical");
    const result = singleJson(
      (
        await runWatch(cwd, [
          "normal-reopened-identical",
          "--json",
          "--verbosity",
          "normal",
          "--max-wait-ms",
          "0",
        ])
      ).lines,
    );
    expect(result.state).toBe("terminal");
    expect(result.output).toEqual({ cycle: 2 });
    const digest = result.digest as {
      readonly type?: string;
      readonly message?: string;
    }[];
    expect(digest).toEqual([
      { type: "workflow.started" },
      { type: "workflow.completed" },
      { type: "workflow.resumed" },
      { type: "workflow.completed" },
    ]);
    expect(JSON.stringify(result)).not.toContain(identicalMessage);
  });

  it("full returns raw JSONL lines with the 200-line cap and cursor-through-emitted-lines replay", async () => {
    const cwd = await tempCwd();
    const allLines = Array.from({ length: 205 }, (_, index) =>
      JSON.stringify(
        event("step.progress", { stepId: "step-1", payload: { message: `p${index}` } }),
      ),
    );
    const fullRunDir = join(cwd, ".trailstep", "runs", "full-many");
    await mkdir(fullRunDir, { recursive: true });
    await writeFile(join(fullRunDir, "events.jsonl"), `${allLines.join("\n")}\n`, "utf8");
    await writeLock(cwd, "full-many");
    const first = singleJson(
      (await runWatch(cwd, ["full-many", "--json", "--verbosity", "full", "--max-wait-ms", "0"]))
        .lines,
    );
    expect(first.lines).toEqual(allLines.slice(0, 200));
    expect(first.truncated).toBe(true);
    expect(first.cursor).toBe(byteLength(`${allLines.slice(0, 200).join("\n")}\n`));
    expect(first.digest).toBeUndefined();

    const second = singleJson(
      (await runWatch(cwd, ["full-many", "--json", "--verbosity", "full", "--max-wait-ms", "0"]))
        .lines,
    );
    expect(second.lines).toEqual(allLines.slice(200));
    expect(second.truncated).toBe(false);
    expect(second.cursor).toBe(byteLength(`${allLines.join("\n")}\n`));
    expect(second.sinceCursor).toBe(first.cursor);
  });

  it("human defaults to compact transitions and throttled still lines; full restores verbose events", async () => {
    const cwd = await tempCwd();
    await writeRunEvents(cwd, "human-run", [
      event("workflow.started"),
      event("step.started", { stepId: "step-1", payload: { title: "Step one" } }),
    ]);
    await writeLock(cwd, "human-run");
    const stillLines: string[] = [];
    useFakeClock();
    const tracked = track(
      (async () => {
        const code = await main({
          argv: ["watch", "human-run"],
          cwd,
          env: {
            TRAILSTEP_WATCH_STILL_INTERVAL_MS: "1000",
            TRAILSTEP_WATCH_POLL_INTERVAL_MS: "50",
          },
          io: {
            writeLine: (line) => stillLines.push(line),
            writeError: () => undefined,
          },
        });
        return code;
      })(),
    );
    await waitForFakeTimerScheduled();
    await driveFakeTimersSteps(tracked, 25);
    expect(tracked.isSettled()).toBe(false);
    expect(stillLines.some((line) => line.includes("still"))).toBe(true);
    expect(stillLines.some((line) => line.includes("state=in-progress"))).toBe(true);
    await appendRunEvent(cwd, "human-run", event("workflow.completed"));
    await expect(driveFakeTimersUntilSettled(tracked)).resolves.toBe(0);
    expect(stillLines).toContain("✓ Workflow completed");

    const verboseCwd = await tempCwd();
    await writeRunEvents(verboseCwd, "verbose-run", [
      event("step.started", {
        stepId: "delegate-turn",
        payload: { title: "Delegate turn", kind: "agent" },
      }),
      event("step.display", {
        stepId: "delegate-turn",
        payload: { message: "Found likely issue" },
      }),
      event("step.completed", { stepId: "delegate-turn" }),
      event("workflow.completed"),
    ]);
    const verbose = await runWatch(verboseCwd, ["verbose-run", "--verbosity", "full"]);
    expect(verbose.code).toBe(0);
    expect(verbose.lines).toContain("→ Delegate turn (agent)");
    expect(verbose.lines).toContain("• Found likely issue");
    expect(verbose.lines).toContain("✓ delegate-turn");
    expect(verbose.lines).toContain("✓ Workflow completed");
  });

  it("keeps --jsonl as raw event NDJSON unaffected by verbosity", async () => {
    const cwd = await tempCwd();
    await writeRunEvents(cwd, "jsonl-run", [
      event("step.progress", { stepId: "delegate-turn", payload: { message: "Halfway" } }),
      event("workflow.completed"),
    ]);
    const captured = await runWatch(cwd, ["jsonl-run", "--jsonl", "--no-follow"]);
    expect(captured.code).toBe(0);
    expect(captured.errors).toEqual([]);
    expect(captured.lines).toHaveLength(2);
    const parsed = jsonLines(captured.lines);
    expect(parsed.map((entry) => entry.type)).toEqual(["step.progress", "workflow.completed"]);
    expect(parsed.every((entry) => !("ok" in entry) && !("data" in entry))).toBe(true);
  });

  it("persists and overrides a local cursor, replays with --since beginning, and keeps the file gitignored", async () => {
    const cwd = await tempCwd();
    const lines = [
      JSON.stringify(event("workflow.started")),
      JSON.stringify(event("step.started", { stepId: "step-1" })),
    ];
    const runDir = join(cwd, ".trailstep", "runs", "cursor-run");
    await mkdir(runDir, { recursive: true });
    await writeFile(join(runDir, "events.jsonl"), `${lines.join("\n")}\n`, "utf8");
    await writeLock(cwd, "cursor-run");

    const first = singleJson(
      (await runWatch(cwd, ["cursor-run", "--json", "--max-wait-ms", "0"])).lines,
    );
    expect(first.sinceCursor).toBe(0);
    expect(first.cursor).toBe(byteLength(`${lines.join("\n")}\n`));
    const cursorFile = await cursorFileFor(cwd, "cursor-run");
    expect(cursorFile).toBe(join(cwd, ".trailstep", "mcp", ".cursor", "cursor-run.json"));
    const repoRoot = join(import.meta.dirname, "../../../../../../..");
    const trailstepIgnore = await readFile(join(repoRoot, ".trailstep", ".gitignore"), "utf8");
    expect(trailstepIgnore.split(/\r?\n/u)).toContain("*");
    expect(JSON.parse(await readFile(cursorFile, "utf8"))).toEqual({
      runId: "cursor-run",
      cursor: first.cursor,
    });

    const thirdLine = JSON.stringify(event("step.completed", { stepId: "step-1" }));
    await appendFile(join(runDir, "events.jsonl"), `${thirdLine}\n`, "utf8");
    const second = singleJson(
      (await runWatch(cwd, ["cursor-run", "--json", "--max-wait-ms", "0"])).lines,
    );
    expect(second.sinceCursor).toBe(first.cursor);
    expect(second.cursor).toBe(byteLength(`${[...lines, thirdLine].join("\n")}\n`));
    expect(second.lastEventType).toBe("step.completed");

    const replay = singleJson(
      (
        await runWatch(cwd, [
          "cursor-run",
          "--json",
          "--cursor",
          "0",
          "--verbosity",
          "full",
          "--max-wait-ms",
          "0",
        ])
      ).lines,
    );
    expect(replay.sinceCursor).toBe(0);
    expect(replay.lines).toEqual([...lines, thirdLine]);

    const fromBeginning = singleJson(
      (
        await runWatch(cwd, [
          "cursor-run",
          "--json",
          "--since",
          "beginning",
          "--verbosity",
          "normal",
          "--max-wait-ms",
          "0",
        ])
      ).lines,
    );
    expect(fromBeginning.sinceCursor).toBe(0);
    expect((fromBeginning.digest as unknown[]).length).toBe(3);
  });

  it("has no legacy 25 second ceiling branch remaining in CLI or MCP watch sources", async () => {
    const repoRoot = join(import.meta.dirname, "../../../../../../..");
    const files = [
      "engine/cli/src/internal/commands/run-lifecycle/watch/watch-command.ts",
      "engine/cli/src/internal/commands/run-lifecycle/watch/watch-result.ts",
      "engine/cli/src/internal/commands/run-lifecycle/watch/watch-log.ts",
      "engine/mcp/src/tools/trst_watch.ts",
      "engine/mcp/src/tools/tool_definitions.ts",
    ];
    for (const relative of files) {
      const source = await readFile(join(repoRoot, relative), "utf8");
      expect(source, relative).not.toMatch(
        /25_000|25000|progresslessCeiling|progressCapableCeiling|25 s|25-second/iu,
      );
    }
  });
});

describe("watch event-line tolerance and project scope", () => {
  it("skips and reports a malformed event line in --jsonl while --json keeps stderr quiet", async () => {
    const cwd = await tempCwd();
    const runDir = await writeRunEvents(cwd, "malformed-run", [
      event("step.display", { stepId: "delegate-turn", payload: { message: "Before" } }),
    ]);
    await writeLock(cwd, "malformed-run");
    await appendFile(join(runDir, "events.jsonl"), "{not json}\n", "utf8");
    await appendFile(
      join(runDir, "events.jsonl"),
      `${JSON.stringify(event("step.progress", { payload: { message: "After" } }))}\n`,
      "utf8",
    );

    const jsonl = await runWatch(cwd, ["malformed-run", "--jsonl", "--no-follow"]);
    expect(jsonl.code).toBe(0);
    expect(jsonl.errors.join("\n")).toContain("Unable to parse event JSONL");
    expect(jsonLines(jsonl.lines).map((entry) => entry.type)).toEqual([
      "step.display",
      "step.progress",
    ]);

    const json = await runWatch(cwd, [
      "malformed-run",
      "--json",
      "--verbosity",
      "normal",
      "--since",
      "beginning",
      "--no-follow",
    ]);
    expect(json.code).toBe(0);
    expect(json.errors).toEqual([]);
    expect(json.lines).toHaveLength(1);
    const snapshot = singleJson(json.lines);
    expect(snapshot.lastEventType).toBe("step.progress");
    expect((snapshot.digest as { readonly type?: string }[]).map((entry) => entry.type)).toEqual([
      "step.display",
      "step.progress",
    ]);
  });

  it("skips and reports a line that is not a TrailStep event", async () => {
    const cwd = await tempCwd();
    const runDir = await writeRunEvents(cwd, "shape-run", [
      event("step.display", { stepId: "delegate-turn", payload: { message: "Before" } }),
    ]);
    await writeLock(cwd, "shape-run");
    await appendFile(
      join(runDir, "events.jsonl"),
      `${JSON.stringify({ hello: "world" })}\n`,
      "utf8",
    );
    const captured = await runWatch(cwd, ["shape-run", "--jsonl", "--no-follow"]);
    expect(captured.code).toBe(0);
    expect(captured.errors.join("\n")).toContain("Unexpected event shape");
    expect(jsonLines(captured.lines).map((entry) => entry.type)).toEqual(["step.display"]);
  });

  it("ignores a partially-written trailing line", async () => {
    const cwd = await tempCwd();
    const runDir = await writeRunEvents(cwd, "partial-run", [
      event("step.display", { stepId: "delegate-turn", payload: { message: "Complete line" } }),
    ]);
    await writeLock(cwd, "partial-run");
    await appendFile(join(runDir, "events.jsonl"), '{"id":"partial"', "utf8");
    const captured = await runWatch(cwd, ["partial-run", "--jsonl", "--no-follow"]);
    expect(captured.code).toBe(0);
    expect(captured.lines).toHaveLength(1);
    expect(JSON.parse(captured.lines[0] as string)).toMatchObject({
      type: "step.display",
      payload: { message: "Complete line" },
    });
  });

  it("finds a run at the project root from a nested directory (AS5-1)", async () => {
    const root = await tempCwd("trailstep-watch-scope-");
    const cwd = join(root, "packages", "sub");
    await mkdir(cwd, { recursive: true });
    await markProjectRoot(root);
    await writeRunEvents(root, "nested-run", [
      event("workflow.completed", { payload: { output: { ok: true } } }),
    ]);
    const captured = await runWatch(cwd, ["nested-run", "--json", "--no-follow"]);
    expect(captured.code).toBe(0);
    const snapshot = singleJson(captured.lines);
    expect(snapshot.state).toBe("terminal");
    expect(snapshot.runId).toBe("nested-run");
    expect(snapshot.output).toEqual({ ok: true });
  });
});

describe("watch progress stream", () => {
  it("emits throttled NDJSON progress on stderr while stdout holds the single final JSON result", async () => {
    const cwd = await tempCwd();
    await writeRunEvents(cwd, "progress-run", [
      event("workflow.started"),
      event("step.started", { stepId: "step-1" }),
    ]);
    await writeLock(cwd, "progress-run");
    useFakeClock();
    const tracked = track(
      runWatch(cwd, ["progress-run", "--json", "--progress-jsonl", "--max-wait-ms", "300"], {
        env: {
          TRAILSTEP_WATCH_PROGRESS_INTERVAL_MS: "100",
          TRAILSTEP_WATCH_POLL_INTERVAL_MS: "50",
        },
      }),
    );
    const captured = await driveFakeTimersUntilSettled(tracked, 50);
    expect(captured.code).toBe(0);
    expect(captured.lines).toHaveLength(1);
    const final = singleJson(captured.lines);
    expect(final).toMatchObject({
      state: "in-progress",
      timedOut: true,
      requestedWaitMs: 300,
      effectiveWaitMs: 300,
    });
    expect(captured.errors.length).toBeGreaterThanOrEqual(2);
    const progress = jsonLines(captured.errors);
    for (const entry of progress) {
      expect(entry).toMatchObject({ type: "progress", state: "in-progress" });
      expect(typeof entry.elapsedMs).toBe("number");
      expect(entry.error).toBeUndefined();
    }
    const elapsed = progress.map((entry) => entry.elapsedMs as number);
    for (let index = 1; index < elapsed.length; index += 1) {
      expect(elapsed[index] as number).toBeGreaterThanOrEqual(elapsed[index - 1] as number);
    }
    expect(progress[0]?.lastEventType).toBe("step.started");
    expect(progress[0]?.step).toBe("step-1");
  });

  it("throttles steady-state progress heartbeats below the poll rate", async () => {
    const cwd = await tempCwd();
    await writeRunEvents(cwd, "progress-many", [
      event("workflow.started"),
      ...Array.from({ length: 30 }, (_, index) =>
        event("step.progress", { stepId: "step-1", payload: { message: `m${index}` } }),
      ),
    ]);
    await writeLock(cwd, "progress-many");
    useFakeClock();
    const tracked = track(
      runWatch(cwd, ["progress-many", "--json", "--progress-jsonl", "--max-wait-ms", "300"], {
        env: {
          TRAILSTEP_WATCH_PROGRESS_INTERVAL_MS: "500",
          TRAILSTEP_WATCH_POLL_INTERVAL_MS: "10",
        },
      }),
    );
    const captured = await driveFakeTimersUntilSettled(tracked, 10);
    expect(captured.code).toBe(0);
    const progress = jsonLines(captured.errors);
    // A 300ms budget at a 10ms poll is ~30 polls; without throttling every poll
    // would emit a line. The 500ms heartbeat window allows only the initial emit.
    expect(observedSleeps.length).toBeGreaterThanOrEqual(10);
    expect(progress).toHaveLength(1);
    expect(progress.length).toBeLessThan(observedSleeps.length);
    expect(progress[0]).toMatchObject({
      type: "progress",
      state: "in-progress",
      lastEventType: "step.progress",
      step: "step-1",
    });
  });

  it("emits a meaningful transition progress line immediately without waiting for the heartbeat", async () => {
    const cwd = await tempCwd();
    await writeRunEvents(cwd, "progress-transition", [
      event("workflow.started"),
      event("step.started", { stepId: "step-1" }),
    ]);
    await writeLock(cwd, "progress-transition");
    useFakeClock();
    const tracked = track(
      runWatch(cwd, ["progress-transition", "--json", "--progress-jsonl", "--max-wait-ms", "400"], {
        env: {
          TRAILSTEP_WATCH_PROGRESS_INTERVAL_MS: "500",
          TRAILSTEP_WATCH_POLL_INTERVAL_MS: "50",
        },
      }),
    );
    await waitForFakeTimerScheduled();
    await driveFakeTimersSteps(tracked, 5);
    expect(tracked.isSettled()).toBe(false);
    await appendRunEvent(cwd, "progress-transition", event("step.completed", { stepId: "step-2" }));
    const captured = await driveFakeTimersUntilSettled(tracked, 50);
    expect(captured.code).toBe(0);
    const progress = jsonLines(captured.errors);
    expect(progress).toHaveLength(2);
    expect(progress[0]).toMatchObject({
      type: "progress",
      state: "in-progress",
      lastEventType: "step.started",
      step: "step-1",
    });
    expect(progress[1]).toMatchObject({
      type: "progress",
      state: "in-progress",
      lastEventType: "step.completed",
      step: "step-2",
    });
    expect(progress[1]?.elapsedMs as number).toBeLessThan(500);
    expect(progress[1]?.elapsedMs as number).toBeGreaterThan(progress[0]?.elapsedMs as number);
  });

  it("keeps an error as a single {error:...} JSON object on stderr", async () => {
    const cwd = await tempCwd();
    const captured = await runWatch(cwd, [
      "missing-progress-run",
      "--json",
      "--progress-jsonl",
      "--max-wait-ms",
      "0",
    ]);
    expect(captured.code).toBe(1);
    expect(captured.lines).toEqual([]);
    expect(captured.errors).toHaveLength(1);
    const payload = JSON.parse(captured.errors[0] as string) as {
      error?: { code?: string };
      type?: string;
    };
    expect(payload.error?.code).toBe("run_not_found");
    expect(payload.type).toBeUndefined();
  });
});

describe("watch argument validation", () => {
  it("rejects invalid verbosity, wait-for, max-wait-ms, and cursor values", async () => {
    const cwd = await tempCwd();
    const invalid: readonly (readonly string[])[] = [
      ["run", "--json", "--verbosity", "loud"],
      ["run", "--json", "--wait-for", "forever"],
      ["run", "--json", "--max-wait-ms", "-1"],
      ["run", "--json", "--cursor", "abc"],
    ];
    for (const argv of invalid) {
      const captured = await runWatch(cwd, argv);
      expect(captured.code, argv.join(" ")).toBe(1);
      expect(captured.lines, argv.join(" ")).toEqual([]);
      const payload = JSON.parse(captured.errors[0] as string) as { error?: { code?: string } };
      expect(payload.error?.code, argv.join(" ")).toBe("usage_error");
    }
  });
});
