import { describe, expect, it } from "vitest";

import { WorkflowCancellationError } from "../../../../cancellation/cancellation.js";
import { runWithStepControl } from "./control.js";

describe("runWithStepControl", () => {
  it("does not read cancellation or invoke the runner when the execution signal is already aborted", async () => {
    const controller = new AbortController();
    const cancellation = new WorkflowCancellationError({
      requestedAt: "2026-01-01T00:00:00.000Z",
      reason: "branch_failure",
      source: "branch:worker-1",
    });
    controller.abort(cancellation);
    let readCalls = 0;
    let runCalls = 0;

    await expect(
      runWithStepControl({
        stepId: "step-a",
        executionSignal: controller.signal,
        readCancellation: async () => {
          readCalls += 1;
          return undefined;
        },
        run: async () => {
          runCalls += 1;
          return "unexpected";
        },
      }),
    ).rejects.toBe(cancellation);
    expect(readCalls).toBe(0);
    expect(runCalls).toBe(0);
  });

  it("lets an execution abort win before the timeout and rejects with its normalized cancellation", async () => {
    const controller = new AbortController();
    const cancellation = new WorkflowCancellationError({
      requestedAt: "2026-01-01T00:00:00.000Z",
      reason: "branch_failure",
      source: "branch:worker-1",
    });
    let runnerAborted = false;
    let rejectRunner: (error: unknown) => void = () => undefined;
    const control = runWithStepControl({
      stepId: "step-a",
      timeoutMs: 5_000,
      executionSignal: controller.signal,
      readCancellation: async () => undefined,
      run: async (signal) => {
        const runner = new Promise<string>((_resolve, reject) => {
          rejectRunner = reject;
        });
        signal.addEventListener(
          "abort",
          () => {
            runnerAborted = true;
            const error = new Error("aborted");
            error.name = "AbortError";
            rejectRunner(error);
          },
          { once: true },
        );
        return await runner;
      },
    });
    await new Promise((resolve) => setTimeout(resolve, 5));
    controller.abort(cancellation);

    await expect(control).rejects.toBe(cancellation);
    expect(runnerAborted).toBe(true);
  });

  it("reports an unexpected step failure that arrives after a cancellation", async () => {
    const reported: unknown[] = [];
    let rejectRun: ((error: unknown) => void) | undefined;
    const runPromise = new Promise<never>((_resolve, reject) => {
      rejectRun = reject;
    });

    const control = runWithStepControl({
      stepId: "step-a",
      readCancellation: cancellationReader(),
      run: () => runPromise,
      onUnexpectedError: (error) => reported.push(error),
    });

    await expect(control).rejects.toBeInstanceOf(WorkflowCancellationError);

    const failure = new Error("boom");
    rejectRun?.(failure);

    // The rejection reaction is a synchronous microtask; one turn proves it ran.
    await Promise.resolve();
    expect(reported).toEqual([failure]);
  });

  it("keeps abort-related rejections quiet", async () => {
    const reported: unknown[] = [];
    let rejectRun: ((error: unknown) => void) | undefined;
    const runPromise = new Promise<never>((_resolve, reject) => {
      rejectRun = reject;
    });

    const control = runWithStepControl({
      stepId: "step-a",
      readCancellation: cancellationReader(),
      run: () => runPromise,
      onUnexpectedError: (error) => reported.push(error),
    });

    await expect(control).rejects.toBeInstanceOf(WorkflowCancellationError);

    const aborted = new Error("The operation was aborted.");
    aborted.name = "AbortError";
    rejectRun?.(aborted);

    // The catch reaction runs in the next microtask; an erroneous report would
    // be pushed synchronously from it, so one turn observes the full effect.
    await Promise.resolve();
    expect(reported).toEqual([]);
  });

  it("rejects a never-settling step at the deadline instead of hanging", async () => {
    let aborted = false;
    const control = runWithStepControl({
      stepId: "uncooperative-do",
      timeoutMs: 25,
      readCancellation: async () => undefined,
      run: (signal) => {
        signal.addEventListener("abort", () => {
          aborted = true;
        });
        return new Promise<never>(() => undefined);
      },
    });

    await expect(control).rejects.toMatchObject({
      failure: {
        code: "step_timeout",
        message: "Step uncooperative-do timed out after 25ms.",
        details: { stepId: "uncooperative-do", timeoutMs: 25 },
      },
    });
    expect(aborted).toBe(true);
  });

  it("does not report a failure that propagates to the caller", async () => {
    const reported: unknown[] = [];
    const failure = new Error("boom");

    await expect(
      runWithStepControl({
        stepId: "step-a",
        readCancellation: async () => undefined,
        run: async () => {
          throw failure;
        },
        onUnexpectedError: (error) => reported.push(error),
      }),
    ).rejects.toBe(failure);

    await Promise.resolve();
    expect(reported).toEqual([]);
  });
});

function cancellationReader(): () => Promise<{ readonly requestedAt: string } | undefined> {
  let calls = 0;

  return async () => {
    calls += 1;
    return calls === 1 ? undefined : { requestedAt: "2026-01-01T00:00:00.000Z" };
  };
}
