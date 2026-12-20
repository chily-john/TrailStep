import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it, vi } from "vitest";
import { done, jsonSchema, step, type Workflow } from "../../../../api/authoring.js";
import { runWorkflow } from "../../../../index.js";

// Capture the real timers before any fake-timer installation in this file.
const realSetTimeout = globalThis.setTimeout;

function withoutBranchStateEvents<T extends { readonly type: string }>(
  events: readonly T[],
): readonly T[] {
  return events.filter(
    (event) => event.type !== "branch.created" && event.type !== "branch.statusChanged",
  );
}

async function driveFakeTimersUntil<T>(
  promise: Promise<T>,
  stepMs = 100,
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
    // Yield the real event loop so pending disk I/O completes and any next
    // fake timer is scheduled before time is advanced.
    await new Promise<void>((resolve) => realSetTimeout(resolve, 0));
    if (settled) break;
    if (vi.getTimerCount() > 0) {
      await vi.advanceTimersByTimeAsync(stepMs);
    }
  }
  if (!settled) {
    throw new Error(
      `fake timers did not settle the run within the step budget (timers=${vi.getTimerCount()}, now=${Date.now()})`,
    );
  }
  if (failure !== undefined) {
    throw failure;
  }
  return value as T;
}

describe("workflow step timeouts", () => {
  it("fails the workflow and aborts a working provider when the effective step timeout elapses", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    try {
      const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-timeout-"));
      let sawAbort = false;
      let abortCount = 0;

      const workflow: Workflow = {
        id: "timeout-workflow",
        timeout: 2_000,
        agents: { default: { size: "default" } },
        start() {
          return step({ id: "slow-agent" })
            .prompt("Take too long.", {
              output: jsonSchema({
                type: "object",
                properties: { ok: { type: "boolean" } },
                required: ["ok"],
                additionalProperties: false,
              }),
            })
            .do((output) => done(output))({});
        },
      };

      const result = await driveFakeTimersUntil(
        runWorkflow({
          workflow,
          input: {},
          runName: "timeout-run",
          cwd,
          trailstepConfig: {
            version: 1,
            customProviders: { worker: { binary: "worker-agent" } },
            agents: { default: [{ provider: "worker" }] },
          },
          workingAgentProcessRunner: async (request) => {
            await new Promise<void>((resolve) => {
              if (request.signal?.aborted) {
                sawAbort = true;
                abortCount += 1;
                resolve();
                return;
              }

              request.signal?.addEventListener(
                "abort",
                () => {
                  sawAbort = true;
                  abortCount += 1;
                  setTimeout(resolve, 0);
                },
                { once: true },
              );
            });
            return { exitCode: 1, stdout: "" };
          },
        }),
      );

      expect(sawAbort).toBe(true);
      expect(abortCount).toBe(2);
      expect(result.status).toBe("failure");
      if (result.status === "failure") {
        expect(result.failure).toMatchObject({
          code: "step_timeout",
          message: "Step slow-agent timed out after 2000ms.",
          details: { stepId: "slow-agent", timeoutMs: 2_000 },
        });
      }
      // A step timeout is a TRANSIENT failure, so automatic step retry re-runs
      // the step once (built-in maxAttempts 2) before it fails for good. Each
      // attempt produces one working-agent attempt failure, which must be in
      // the trail before the terminal event.
      const eventTypesAtTerminal = withoutBranchStateEvents(result.events).map(
        (event) => event.type,
      );
      expect(eventTypesAtTerminal).toEqual([
        "workflow.started",
        "step.started",
        "step.progress",
        "agent.targetSelected",
        "agent.spawned",
        "agent.promptSent",
        "agent.attemptFailed",
        "step.attemptFailed",
        "step.progress",
        "agent.targetSelected",
        "agent.spawned",
        "agent.promptSent",
        "agent.attemptFailed",
        "step.failed",
        "workflow.failed",
      ]);

      // Explicit deterministic boundary: after the terminal result resolves,
      // flush timer/microtask work and prove the live event list does not grow.
      await vi.advanceTimersByTimeAsync(0);
      await new Promise<void>((resolve) => realSetTimeout(resolve, 0));
      expect(withoutBranchStateEvents(result.events).map((event) => event.type)).toEqual(
        eventTypesAtTerminal,
      );
      expect(result.events.filter((event) => event.type === "agent.attemptFailed")).toHaveLength(2);
    } finally {
      vi.useRealTimers();
    }
  });
});
