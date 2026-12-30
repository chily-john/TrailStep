import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it, vi } from "vitest";
import {
  absoluteDone,
  absoluteFail,
  done,
  fail,
  parallel,
  step,
  type Workflow,
} from "../../../api/authoring.js";
import { type PlainObject, parseTrailStepConfig, runWorkflow } from "../../../index.js";
import { derivedCancellationMarker } from "../cancellation/cancellation.js";
import { readDerivedTrack } from "./run-workflow.test-support.js";
import { TRACK_CANCELLATION_BARRIER_MS } from "./scheduler/events.js";

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function deferred(): { readonly promise: Promise<void>; resolve(): void } {
  let resolvePromise: () => void = () => undefined;
  const promise = new Promise<void>((resolve) => {
    resolvePromise = resolve;
  });
  return { promise, resolve: resolvePromise };
}

async function readPersistedEvents(runDir: string): Promise<readonly Record<string, unknown>[]> {
  const contents = await readFile(join(runDir, "events.jsonl"), "utf8");
  return contents
    .split("\n")
    .filter((line) => line.length > 0)
    .map((line) => JSON.parse(line) as Record<string, unknown>);
}

describe("fail-fast sibling cancellation", () => {
  it("aborts an active working-agent sibling and writes paired step.cancelled before workflow.failed", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-fail-fast-"));
    const siblingStarted = deferred();
    let abortObserved = false;
    let abortedAt: number | undefined;
    const failingBranch = step({ id: "fail-fast-failing" }).do(async () => {
      await siblingStarted.promise;
      return fail({ code: "branch_failed", message: "fail fast friend" });
    });
    const slowBranch = step({ id: "fail-fast-slow" })
      .prompt("Do slow work.", { output: { ok: "boolean" }, agent: "worker" })
      .do((output) => done(output))({});
    const workflow: Workflow<Record<string, never>, PlainObject> = {
      id: "fail-fast-cancellation-workflow",
      agents: { worker: { size: "medium" } },
      start() {
        return [failingBranch(), slowBranch];
      },
    };

    const result = await runWorkflow({
      workflow,
      input: {},
      runName: "fail-fast-cancellation",
      cwd,
      scheduler: { workers: 2 },
      trailstepConfig: parseTrailStepConfig({
        version: 1,
        customProviders: { slow: { binary: "slow-agent" } },
        agents: { medium: [{ provider: "slow" }] },
      }),
      workingAgentProcessRunner: async (request) => {
        siblingStarted.resolve();
        return await new Promise<never>((_, reject) => {
          const abort = (): void => {
            abortObserved = true;
            abortedAt = Date.now();
            const error = new Error("aborted");
            error.name = "AbortError";
            reject(error);
          };
          if (request.signal?.aborted === true) {
            abort();
            return;
          }
          request.signal?.addEventListener("abort", abort, { once: true });
        });
      },
    });

    expect(result.status).toBe("failure");
    if (result.status !== "failure") {
      throw new Error("expected fail-fast run to fail");
    }
    expect(abortObserved).toBe(true);
    expect(abortedAt).toBeDefined();

    const track = await readDerivedTrack(result.runDir);
    expect(track).toMatchObject({ terminalKind: "failure" });
    const terminalBranchId = track.terminalBranchId;
    expect(typeof terminalBranchId).toBe("string");
    const derived = result.events.find(
      (event) => event.type === "branch.statusChanged" && event.payload.status === "failed",
    );
    expect(derived?.payload.branchId).toBe(terminalBranchId);

    const cancelledStatusIndex = result.events.findIndex(
      (event) =>
        event.type === "branch.statusChanged" &&
        event.payload.status === "cancelled" &&
        event.payload.branchId !== terminalBranchId,
    );
    const cancelledStepIndex = result.events.findIndex(
      (event) => event.type === "step.cancelled" && event.stepId === "fail-fast-slow",
    );
    const workflowFailedIndex = result.events.findIndex(
      (event) => event.type === "workflow.failed",
    );
    expect(cancelledStatusIndex).toBeGreaterThanOrEqual(0);
    expect(cancelledStepIndex).toBeGreaterThanOrEqual(0);
    expect(workflowFailedIndex).toBeGreaterThan(cancelledStatusIndex);
    expect(workflowFailedIndex).toBeGreaterThan(cancelledStepIndex);

    const startedIndex = result.events.findIndex(
      (event) => event.type === "step.started" && event.stepId === "fail-fast-slow",
    );
    expect(startedIndex).toBeGreaterThanOrEqual(0);
    expect(startedIndex).toBeLessThan(cancelledStepIndex);
    const cancelledStep = result.events[cancelledStepIndex];
    const cancelledBranchId = cancelledStep?.payload.branchId;
    expect(cancelledStep?.payload).toMatchObject({
      branchId: cancelledBranchId,
      reason: "branch_failure",
      source: `branch:${String(terminalBranchId)}`,
    });
    expect(typeof cancelledStep?.payload.requestedAt).toBe("string");
    expect(cancelledStep?.stepId).toBe("fail-fast-slow");

    const afterTerminal = result.events
      .slice(workflowFailedIndex + 1)
      .filter(
        (event) =>
          event.type.startsWith("step.") ||
          event.type.startsWith("agent.") ||
          event.type.startsWith("branch.") ||
          event.type.startsWith("wait.") ||
          event.type.startsWith("interactive.") ||
          event.type.startsWith("subPrompt."),
      );
    expect(afterTerminal).toEqual([]);
  }, 6_000);

  it("excludes the terminal owner from the barrier and emits no orphan step.cancelled for queued siblings", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-fail-fast-queued-"));
    const failingBranch = step({ id: "queued-owner-failing" }).do(() =>
      fail({ code: "branch_failed", message: "owner fails immediately" }),
    );
    const queuedBranch = step({ id: "queued-sibling-step" }).do(() =>
      done({ value: "never runs" }),
    );
    const workflow: Workflow<Record<string, never>, PlainObject> = {
      id: "queued-sibling-fail-fast-workflow",
      start() {
        return [failingBranch(), queuedBranch()];
      },
    };

    const timerSpy = vi.spyOn(globalThis, "setTimeout");
    let result: Awaited<ReturnType<typeof runWorkflow>>;
    try {
      result = await runWorkflow({
        workflow,
        input: {},
        runName: "queued-sibling-fail-fast",
        cwd,
        scheduler: { workers: 1 },
      });
    } finally {
      timerSpy.mockRestore();
    }

    expect(result.status).toBe("failure");
    // Without owner exclusion the terminalizing worker's own tracked promise
    // stays pending and arms the full cancellation barrier timer. Excluding
    // the owner leaves no sibling workers, so no barrier timer is scheduled.
    expect(timerSpy.mock.calls.some((call) => call[1] === TRACK_CANCELLATION_BARRIER_MS)).toBe(
      false,
    );
    expect(
      result.events.some(
        (event) => event.type === "step.started" && event.stepId === "queued-sibling-step",
      ),
    ).toBe(false);
    expect(
      result.events.some(
        (event) => event.type === "step.cancelled" && event.stepId === "queued-sibling-step",
      ),
    ).toBe(false);
    const cancelledBranchEvent = result.events.find(
      (event) => event.type === "branch.statusChanged" && event.payload.status === "cancelled",
    );
    expect(cancelledBranchEvent).toBeDefined();
  }, 6_000);

  it("bounds a non-cooperative sibling at the terminalization barrier", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-fail-fast-noncoop-"));
    const siblingStarted = deferred();
    let siblingSawAbort = false;
    const failingBranch = step({ id: "noncoop-failing" }).do(async () => {
      await siblingStarted.promise;
      return fail({ code: "branch_failed", message: "noncooperative sibling" });
    });
    const slowBranch = step({ id: "noncoop-slow" })
      .prompt("Ignore abort.", { output: { ok: "boolean" }, agent: "worker" })
      .do((output) => done(output))({});
    const workflow: Workflow<Record<string, never>, PlainObject> = {
      id: "noncooperative-sibling-workflow",
      agents: { worker: { size: "medium" } },
      start() {
        return [failingBranch(), slowBranch];
      },
    };

    const result = await runWorkflow({
      workflow,
      input: {},
      runName: "noncooperative-sibling",
      cwd,
      scheduler: { workers: 2 },
      trailstepConfig: parseTrailStepConfig({
        version: 1,
        customProviders: { slow: { binary: "slow-agent" } },
        agents: { medium: [{ provider: "slow" }] },
      }),
      workingAgentProcessRunner: async (request) => {
        siblingStarted.resolve();
        request.signal?.addEventListener(
          "abort",
          () => {
            siblingSawAbort = true;
          },
          { once: true },
        );
        return await new Promise<never>(() => undefined);
      },
    });

    expect(result.status).toBe("failure");
    expect(siblingSawAbort).toBe(true);
    // The per-test timeout bounds the terminalization barrier wait; reaching
    // this assertion proves the non-cooperative sibling did not hang the run.
    const track = await readDerivedTrack(result.runDir);
    expect(track).toMatchObject({ terminalKind: "failure" });
    expect(result.events.at(-1)?.type).toBe("workflow.failed");
  }, 6_000);

  it("terminates the default working-agent child process when a sibling fails fast", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-fail-fast-child-"));
    const pidFile = join(cwd, "slow-child.pid");
    const script = `require("node:fs").writeFileSync(${JSON.stringify(pidFile)}, String(process.pid)); setTimeout(() => {}, 60000);`;
    const failingBranch = step({ id: "child-failing" }).do(async () => {
      for (let attempt = 0; attempt < 100; attempt += 1) {
        try {
          const contents = await readFile(pidFile, "utf8");
          if (contents.length > 0) {
            break;
          }
        } catch {
          await delay(20);
        }
      }
      return fail({ code: "branch_failed", message: "kill child sibling" });
    });
    const slowBranch = step({ id: "child-slow" })
      .prompt("Run child.", { output: { ok: "boolean" }, agent: "worker" })
      .do((output) => done(output))({});
    const workflow: Workflow<Record<string, never>, PlainObject> = {
      id: "fail-fast-child-workflow",
      agents: { worker: { size: "medium" } },
      start() {
        return [failingBranch(), slowBranch];
      },
    };

    const result = await runWorkflow({
      workflow,
      input: {},
      runName: "fail-fast-child",
      cwd,
      scheduler: { workers: 2 },
      trailstepConfig: parseTrailStepConfig({
        version: 1,
        customProviders: {
          child: { binary: process.execPath, args: ["-e", script] },
        },
        agents: { medium: [{ provider: "child" }] },
      }),
    });

    expect(result.status).toBe("failure");
    const pid = Number((await readFile(pidFile, "utf8")).trim());
    expect(Number.isInteger(pid) && pid > 0).toBe(true);
    let alive = true;
    for (let attempt = 0; attempt < 120; attempt += 1) {
      try {
        process.kill(pid, 0);
      } catch {
        alive = false;
        break;
      }
      await delay(25);
    }
    if (alive) {
      try {
        process.kill(pid, "SIGKILL");
      } catch {
        // already gone
      }
    }
    expect(alive).toBe(false);
  }, 10_000);

  it("drops late split children and post-terminal events after workflow.failed", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-fail-fast-late-split-"));
    const splitStarted = deferred();
    const splitGate = deferred();
    const failingBranch = step({ id: "late-split-failing" }).do(async () => {
      await splitStarted.promise;
      return fail({ code: "branch_failed", message: "late split failure" });
    });
    const childA = step({ id: "late-child-a" }).do(() => done({ child: "a" }));
    const childB = step({ id: "late-child-b" }).do(() => done({ child: "b" }));
    const splittingBranch = step({ id: "late-splitter" }).do(async () => {
      splitStarted.resolve();
      await splitGate.promise;
      return [childA(), childB()];
    });
    const workflow: Workflow<Record<string, never>, PlainObject> = {
      id: "late-split-workflow",
      start() {
        return [failingBranch(), splittingBranch()];
      },
    };

    const result = await runWorkflow({
      workflow,
      input: {},
      runName: "late-split",
      cwd,
      scheduler: { workers: 2 },
    });
    expect(result.status).toBe("failure");
    const trackBefore = await readDerivedTrack(result.runDir);
    expect(trackBefore).toMatchObject({ terminalKind: "failure" });
    const branchCountBefore = (trackBefore.branches as readonly string[]).length;

    splitGate.resolve();
    await delay(150);

    const persisted = await readPersistedEvents(result.runDir);
    const workflowFailedIndex = persisted.findIndex((event) => event.type === "workflow.failed");
    expect(workflowFailedIndex).toBeGreaterThanOrEqual(0);
    expect(persisted.slice(workflowFailedIndex + 1)).toEqual([]);
    expect(
      persisted.some(
        (event) =>
          event.type === "branch.created" &&
          (event.payload as Record<string, unknown>).source === "late-splitter" &&
          String((event.payload as Record<string, unknown>).parentBranchId ?? "").length > 0,
      ),
    ).toBe(false);
    const trackAfter = await readDerivedTrack(result.runDir);
    expect((trackAfter.branches as readonly string[]).length).toBe(branchCountBefore);
  }, 8_000);

  it("derives absolute terminal cancellation reasons and omits source without a terminal branch", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-fail-fast-absolute-"));
    const slowStarted = deferred();
    const slowAgentRunner = async (request: { readonly signal?: AbortSignal }): Promise<never> => {
      slowStarted.resolve();
      return await new Promise<never>((_, reject) => {
        const abort = (): void => {
          const error = new Error("aborted");
          error.name = "AbortError";
          reject(error);
        };
        if (request.signal?.aborted === true) {
          abort();
          return;
        }
        request.signal?.addEventListener("abort", abort, { once: true });
      });
    };
    const makeSlow = () =>
      step({ id: "absolute-slow" })
        .prompt("Slow.", { output: { ok: "boolean" }, agent: "worker" })
        .do((output) => done(output))({});
    const config = parseTrailStepConfig({
      version: 1,
      customProviders: { slow: { binary: "slow-agent" } },
      agents: { medium: [{ provider: "slow" }] },
    });

    const doneWorkflow: Workflow<Record<string, never>, PlainObject> = {
      id: "absolute-done-cancellation-workflow",
      agents: { worker: { size: "medium" } },
      start() {
        return [
          step({ id: "absolute-winner" }).do(() => absoluteDone({ winner: true }))(),
          makeSlow(),
        ];
      },
    };
    const doneResult = await runWorkflow({
      workflow: doneWorkflow,
      input: {},
      runName: "absolute-done-cancellation",
      cwd,
      scheduler: { workers: 2 },
      trailstepConfig: config,
      workingAgentProcessRunner: slowAgentRunner,
    });
    expect(doneResult.status).toBe("success");
    const doneTrack = await readDerivedTrack(doneResult.runDir);
    const doneCancelled = doneResult.events.find((event) => event.type === "step.cancelled");
    expect(doneCancelled?.payload).toMatchObject({
      reason: "absolute_done",
      source: `branch:${String(doneTrack.terminalBranchId)}`,
    });

    const failStarted = deferred();
    const failWorkflow: Workflow<Record<string, never>, PlainObject> = {
      id: "absolute-fail-cancellation-workflow",
      agents: { worker: { size: "medium" } },
      start() {
        return [
          step({ id: "absolute-loser" }).do(() =>
            absoluteFail({ code: "absolute_failed", message: "absolute failure" }),
          )(),
          makeSlow(),
        ];
      },
    };
    const failResult = await runWorkflow({
      workflow: failWorkflow,
      input: {},
      runName: "absolute-fail-cancellation",
      cwd,
      scheduler: { workers: 2 },
      trailstepConfig: config,
      workingAgentProcessRunner: async (request) => {
        failStarted.resolve();
        return await slowAgentRunner(request);
      },
    });
    expect(failResult.status).toBe("failure");
    const failTrack = await readDerivedTrack(failResult.runDir);
    const failCancelled = failResult.events.find((event) => event.type === "step.cancelled");
    expect(failCancelled?.payload).toMatchObject({
      reason: "absolute_fail",
      source: `branch:${String(failTrack.terminalBranchId)}`,
    });
    expect(failStarted).toBeDefined();

    expect(
      derivedCancellationMarker({
        status: "cancelled",
        requestedAt: "2026-01-01T00:00:00.000Z",
      }),
    ).toEqual({
      requestedAt: "2026-01-01T00:00:00.000Z",
      reason: "workflow_cancelled",
    });
    expect(
      derivedCancellationMarker({
        status: "failure",
        terminalKind: "failure",
        requestedAt: "2026-01-01T00:00:00.000Z",
      }),
    ).toEqual({
      requestedAt: "2026-01-01T00:00:00.000Z",
      reason: "branch_failure",
    });
  }, 6_000);

  it("omits cancellation source for a post-join failure terminalization", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-fail-fast-post-join-"));
    const slowStarted = deferred();
    const fastA = step({ id: "post-fast-a" }).do(() => done({ value: 1 }));
    const fastB = step({ id: "post-fast-b" }).do(() => done({ value: 2 }));
    const failingPostBranch = step({ id: "post-parent" }).do(() =>
      parallel([fastA(), fastB()], { failurePolicy: "all-settled" }).post(() => {
        throw new Error("post join exploded");
      }),
    )({});
    const slowBranch = step({ id: "post-slow" })
      .prompt("Slow sibling.", { output: { ok: "boolean" }, agent: "worker" })
      .do((output) => done(output))({});
    const workflow: Workflow<Record<string, never>, PlainObject> = {
      id: "post-join-failure-cancellation-workflow",
      agents: { worker: { size: "medium" } },
      start() {
        return [failingPostBranch, slowBranch];
      },
    };

    const result = await runWorkflow({
      workflow,
      input: {},
      runName: "post-join-failure",
      cwd,
      scheduler: { workers: 4 },
      trailstepConfig: parseTrailStepConfig({
        version: 1,
        customProviders: { slow: { binary: "slow-agent" } },
        agents: { medium: [{ provider: "slow" }] },
      }),
      workingAgentProcessRunner: async (request) => {
        slowStarted.resolve();
        return await new Promise<never>((_, reject) => {
          const abort = (): void => {
            const error = new Error("aborted");
            error.name = "AbortError";
            reject(error);
          };
          if (request.signal?.aborted === true) {
            abort();
            return;
          }
          request.signal?.addEventListener("abort", abort, { once: true });
        });
      },
    });

    expect(result.status).toBe("failure");
    if (result.status !== "failure") {
      throw new Error("expected post-join failure");
    }
    expect(result.failure.code).toBe("step_execution_failed");
    const cancelled = result.events.find(
      (event) => event.type === "step.cancelled" && event.stepId === "post-slow",
    );
    expect(cancelled?.payload).toMatchObject({ reason: "branch_failure" });
    expect(cancelled?.payload.source).toBeUndefined();
  }, 6_000);
});
