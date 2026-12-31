import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";
import {
  defineWorkflow,
  done,
  fail,
  parallel,
  step,
  type Workflow,
} from "../../../api/authoring.js";
import { type PlainObject, runWorkflow } from "../../../index.js";

function countEvents(
  events: readonly { readonly type: string; readonly stepId?: string }[],
  type: string,
  stepId: string,
): number {
  return events.filter((event) => event.type === type && event.stepId === stepId).length;
}

async function answerWait(
  runDir: string,
  artifactPaths: { readonly answerFile: string },
  answer: PlainObject,
): Promise<void> {
  await writeFile(join(runDir, artifactPaths.answerFile), `${JSON.stringify(answer)}\n`, "utf8");
}

function sequentialStageWorkflow(options: {
  readonly waitIn?: "none" | "first" | "middle" | "last";
}): {
  readonly workflow: Workflow<{ value: number }, PlainObject>;
  readonly dispatches: { first: number; middle: number; last: number };
} {
  const dispatches = { first: 0, middle: 0, last: 0 };
  const promptStage = (name: "first" | "middle" | "last", id: string) => {
    const promptStep = step({ id: `${id}-work` })
      .prompt<{ value: number }, { value: number }>("Do stage work.", {
        output: { value: "number" },
        adapter: async ({ messages, tools }) => {
          if (messages.length === 1) {
            return;
          }
          dispatches[name] += 1;
          await tools[0]?.call({ value: 1 });
        },
      })
      .do((output: { value: number }) => done({ value: output.value + 1 }));
    return defineWorkflow<{ value: number }, { value: number }>({
      id,
      inputShape: { value: "number" },
      outputShape: { value: "number" },
      start(input) {
        if (options.waitIn === name) {
          const waitStep = step({ id: `${id}-wait` })
            .wait({
              id: "approval",
              kind: "input",
              message: `Approve ${name}?`,
              output: { approved: "boolean" },
            })
            .do((input: PlainObject) => {
              const waits = (input as { readonly waits?: Record<string, PlainObject> }).waits;
              expect(waits?.approval?.approved).toBe(true);
              return promptStep(input as { value: number });
            });
          return waitStep(input);
        }
        return promptStep(input);
      },
    });
  };

  const lastStage = promptStage("last", "stage-last");
  const middleStage = promptStage("middle", "stage-middle");
  const firstStage = promptStage("first", "stage-first");
  const firstBoundary = step({ id: "boundary-first" }).do((input: { value: number }) =>
    firstStage(input).post((output) =>
      step({ id: "boundary-middle" }).do((next: { value: number }) =>
        middleStage(next).post((middleOutput) =>
          step({ id: "boundary-last" }).do((lastInput: { value: number }) => lastStage(lastInput))(
            middleOutput,
          ),
        ),
      )(output),
    ),
  );

  const workflow: Workflow<{ value: number }, PlainObject> = {
    id: "sequential-invocation-composition",
    inputShape: { value: "number" },
    start(input) {
      return firstBoundary(input);
    },
  };
  return { workflow, dispatches };
}

describe("runWorkflow workflow invocation chain resume", () => {
  it("continues a wait in the last stage without re-dispatching earlier stages", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-invocation-wait-last-"));
    const { workflow, dispatches } = sequentialStageWorkflow({ waitIn: "last" });

    const waiting = await runWorkflow({
      workflow,
      input: { value: 1 },
      runName: "invocation-wait-last",
      cwd,
    });
    expect(waiting.status).toBe("waiting");
    if (waiting.status !== "waiting") {
      throw new Error(`expected waiting, received ${waiting.status}`);
    }
    expect(dispatches).toEqual({ first: 1, middle: 1, last: 0 });

    await answerWait(waiting.runDir, waiting.wait.artifactPaths, { approved: true });
    const resumed = await runWorkflow({
      workflow,
      continue: { runDir: waiting.runDir },
      cwd,
    });
    expect(resumed.status).toBe("success");
    if (resumed.status !== "success") {
      throw new Error(`${resumed.failure.code}: ${resumed.failure.message}`);
    }
    expect(dispatches).toEqual({ first: 1, middle: 1, last: 1 });
    expect(countEvents(resumed.events, "step.started", "stage-first-work")).toBe(1);
    expect(countEvents(resumed.events, "step.started", "stage-middle-work")).toBe(1);
    const resumedStart = resumed.events.findIndex((event) => event.type === "workflow.resumed");
    expect(
      resumed.events
        .slice(resumedStart + 1)
        .some(
          (event) =>
            (event.type === "step.started" || event.type === "step.completed") &&
            (event.stepId === "stage-first-work" || event.stepId === "stage-middle-work"),
        ),
    ).toBe(false);
  });

  it("continues a wait in the first and middle stage", async () => {
    for (const waitIn of ["first", "middle"] as const) {
      const cwd = await mkdtemp(join(tmpdir(), `trailstep-core-invocation-wait-${waitIn}-`));
      const { workflow, dispatches } = sequentialStageWorkflow({ waitIn });
      const waiting = await runWorkflow({
        workflow,
        input: { value: 3 },
        runName: `invocation-wait-${waitIn}`,
        cwd,
      });
      expect(waiting.status).toBe("waiting");
      if (waiting.status !== "waiting") {
        throw new Error(`expected waiting, received ${waiting.status}`);
      }
      await answerWait(waiting.runDir, waiting.wait.artifactPaths, { approved: true });
      const resumed = await runWorkflow({
        workflow,
        continue: { runDir: waiting.runDir },
        cwd,
      });
      expect(resumed.status).toBe("success");
      if (resumed.status !== "success") {
        throw new Error(`${resumed.failure.code}: ${resumed.failure.message}`);
      }
      expect(dispatches).toEqual({ first: 1, middle: 1, last: 1 });
    }
  });

  it("continues a branch-scoped wait inside an invoked stage parallel (wait-answered track continue)", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-stage-parallel-wait-"));
    let quickRuns = 0;
    let waitRuns = 0;
    let waitPromptRuns = 0;
    const waitBranch = step({ id: "parallel-wait-branch" })
      .wait({
        id: "approval",
        kind: "input",
        message: "Approve stage parallel?",
        output: { approved: "boolean" },
      })
      .prompt<PlainObject, { value: string }>("Stage reviewer work.", {
        output: { value: "string" },
        agent: "reviewer",
        adapter: async ({ messages, tools }) => {
          if (messages.length === 1) {
            return;
          }
          waitPromptRuns += 1;
          await tools[0]?.call({ value: "waited" });
        },
      })
      .do((input: PlainObject) => {
        waitRuns += 1;
        const waits = (input as { readonly waits?: Record<string, PlainObject> }).waits;
        expect(waits?.approval?.approved).toBe(true);
        return done({ value: "waited" });
      });
    const quickBranch = step({ id: "parallel-quick-branch" }).do(() => {
      quickRuns += 1;
      return done({ value: "quick" });
    });
    const joinStep = step({ id: "parallel-stage-join" }).do(
      (input: { readonly branches: Record<string, { readonly value?: string }> }) =>
        done({
          value: Object.values(input.branches)
            .map((branch) => branch.value ?? "")
            .sort()
            .join(","),
        }),
    );
    const StageParallel = defineWorkflow<{ value: number }, { value: string }>({
      id: "stage-parallel-context",
      inputShape: { value: "number" },
      outputShape: { value: "string" },
      agents: { reviewer: { size: "small" } },
      start() {
        return parallel<{ value: string }>([waitBranch({}), quickBranch({})]).post((output) =>
          joinStep(
            output as unknown as {
              readonly branches: Record<string, { readonly value?: string }>;
            },
          ),
        );
      },
    });
    const nextStep = step({ id: "after-parallel-next" }).do((input: { value: string }) =>
      done({ final: input.value.toUpperCase() }),
    );
    const StageNext = defineWorkflow<{ value: string }, { final: string }>({
      id: "stage-next-context",
      inputShape: { value: "string" },
      outputShape: { final: "string" },
      start(input) {
        return nextStep(input);
      },
    });
    const rootBoundary = step({ id: "parallel-root-boundary" }).do((input: { value: number }) =>
      StageParallel(input).post((output) =>
        step({ id: "parallel-root-next-boundary" }).do((next: { value: string }) =>
          StageNext(next),
        )(output),
      ),
    );
    const workflow: Workflow<{ value: number }, PlainObject> = {
      id: "stage-parallel-composition",
      inputShape: { value: "number" },
      start(input) {
        return rootBoundary(input);
      },
    };

    const waiting = await runWorkflow({
      workflow,
      input: { value: 1 },
      runName: "stage-parallel-wait",
      cwd,
      scheduler: { workers: 1 },
    });
    expect(waiting.status).toBe("waiting");
    if (waiting.status !== "waiting") {
      throw new Error(`expected waiting, received ${waiting.status}`);
    }
    expect(quickRuns).toBe(1);
    expect(waitRuns).toBe(0);

    await answerWait(waiting.runDir, waiting.wait.artifactPaths, { approved: true });
    const resumed = await runWorkflow({
      workflow,
      continue: { runDir: waiting.runDir },
      cwd,
      scheduler: { workers: 1 },
    });
    expect(resumed.status).toBe("success");
    if (resumed.status !== "success") {
      throw new Error(`${resumed.failure.code}: ${resumed.failure.message}`);
    }
    expect(resumed.output).toEqual({ final: "QUICK,WAITED" });
    expect(quickRuns).toBe(1);
    expect(waitRuns).toBe(1);
    expect(waitPromptRuns).toBe(1);
    expect(countEvents(resumed.events, "step.started", "parallel-quick-branch")).toBe(1);
    const waitStepEvent = resumed.events.find(
      (event) => event.type === "step.started" && event.stepId === "parallel-wait-branch",
    );
    expect(waitStepEvent?.workflowId).toBe("stage-parallel-context");
    expect(
      resumed.events.find(
        (event) =>
          event.type === "branch.created" &&
          event.payload.branchId === waitStepEvent?.payload.branchId,
      )?.payload.workflowId,
    ).toBe("stage-parallel-context");
  });

  it("propagates stage agents/retry/timeout to live parallel branches (B6)", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-stage-b6-context-"));
    let promptDispatches = 0;
    const promptBranch = step({ id: "b6-prompt-branch" })
      .prompt<{ value: number }, { value: number }>("Stage reviewer work.", {
        output: { value: "number" },
        agent: "reviewer",
        adapter: async ({ messages, tools }) => {
          if (messages.length === 1) {
            return;
          }
          promptDispatches += 1;
          if (promptDispatches === 1) {
            throw new Error("first attempt fails");
          }
          await tools[0]?.call({ value: 7 });
        },
      })
      .do((output: { value: number }) => done({ value: output.value }));
    const sibling = step({ id: "b6-sibling" }).do(() => done({ value: 0 }));
    const StageContext = defineWorkflow<{ value: number }, PlainObject>({
      id: "stage-b6-context",
      inputShape: { value: "number" },
      agents: { reviewer: { size: "small" } },
      retry: { maxAttempts: 3, retryOn: "always" },
      start() {
        return parallel<PlainObject>([promptBranch({ value: 1 }), sibling({})]);
      },
    });
    const rootBoundary = step({ id: "b6-root-boundary" }).do((input: { value: number }) =>
      StageContext(input),
    );
    const workflow: Workflow<{ value: number }, PlainObject> = {
      id: "stage-b6-composition",
      inputShape: { value: "number" },
      start(input) {
        return rootBoundary(input);
      },
    };

    const result = await runWorkflow({
      workflow,
      input: { value: 1 },
      runName: "stage-b6-retry",
      cwd,
      scheduler: { workers: 2 },
    });
    expect(result.status).toBe("success");
    if (result.status !== "success") {
      throw new Error(`${result.failure.code}: ${result.failure.message}`);
    }
    expect(promptDispatches).toBe(2);
    const promptStepEvent = result.events.find(
      (event) => event.type === "step.started" && event.stepId === "b6-prompt-branch",
    );
    expect(promptStepEvent?.workflowId).toBe("stage-b6-context");
    expect(
      result.events.find(
        (event) =>
          event.type === "branch.created" &&
          event.payload.branchId === promptStepEvent?.payload.branchId,
      )?.payload.workflowId,
    ).toBe("stage-b6-context");

    const timeoutCwd = await mkdtemp(join(tmpdir(), "trailstep-core-stage-b6-timeout-"));
    const slowBranch = step({ id: "b6-slow-branch" }).do(async () => {
      await new Promise((resolve) => setTimeout(resolve, 120));
      return done({ slow: true });
    });
    const TimeoutStage = defineWorkflow<{ value: number }, PlainObject>({
      id: "stage-b6-timeout-context",
      inputShape: { value: "number" },
      timeout: 30,
      start() {
        return parallel<PlainObject>([slowBranch({})]);
      },
    });
    const timeoutBoundary = step({ id: "b6-timeout-boundary" }).do((input: { value: number }) =>
      TimeoutStage(input),
    );
    const timeoutWorkflow: Workflow<{ value: number }, PlainObject> = {
      id: "stage-b6-timeout-composition",
      inputShape: { value: "number" },
      start(input) {
        return timeoutBoundary(input);
      },
    };
    const timedOut = await runWorkflow({
      workflow: timeoutWorkflow,
      input: { value: 1 },
      runName: "stage-b6-timeout",
      cwd: timeoutCwd,
      scheduler: { workers: 1 },
    });
    expect(timedOut.status).toBe("failure");
    if (timedOut.status !== "failure") {
      throw new Error("expected stage timeout failure");
    }
    expect(timedOut.failure.code).toBe("step_timeout");
    expect(timedOut.failure.message).toContain("timed out after 30ms");
  });

  it("continues a post-join wait inside an invoked stage", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-stage-post-join-wait-"));
    let branchRuns = 0;
    const branchA = step({ id: "post-join-stage-a" }).do(() => {
      branchRuns += 1;
      return done({ value: "a" });
    });
    const branchB = step({ id: "post-join-stage-b" }).do(() => {
      branchRuns += 1;
      return done({ value: "b" });
    });
    const joinWait = step({ id: "post-join-stage-wait" })
      .wait({
        id: "approval",
        kind: "input",
        message: "Approve stage post join?",
        output: { approved: "boolean" },
      })
      .do((input: PlainObject) => {
        const waits = (input as { readonly waits?: Record<string, PlainObject> }).waits;
        return done({ approved: waits?.approval?.approved === true });
      });
    const StagePostJoin = defineWorkflow<{ value: number }, { approved: boolean }>({
      id: "stage-post-join-context",
      inputShape: { value: "number" },
      outputShape: { approved: "boolean" },
      start() {
        return parallel<{ approved: boolean }>([branchA({}), branchB({})]).post(() => joinWait({}));
      },
    });
    const afterStage = step({ id: "post-join-after-stage" }).do((input: { approved: boolean }) =>
      done({ doneAfterJoin: input.approved }),
    );
    const rootBoundary = step({ id: "post-join-root-boundary" }).do((input: { value: number }) =>
      StagePostJoin(input).post(afterStage),
    );
    const workflow: Workflow<{ value: number }, PlainObject> = {
      id: "stage-post-join-composition",
      inputShape: { value: "number" },
      start(input) {
        return rootBoundary(input);
      },
    };

    const waiting = await runWorkflow({
      workflow,
      input: { value: 1 },
      runName: "stage-post-join-wait",
      cwd,
      scheduler: { workers: 1 },
    });
    expect(waiting.status).toBe("waiting");
    if (waiting.status !== "waiting") {
      throw new Error(`expected waiting, received ${waiting.status}`);
    }
    expect(branchRuns).toBe(2);
    await answerWait(waiting.runDir, waiting.wait.artifactPaths, { approved: true });
    const resumed = await runWorkflow({
      workflow,
      continue: { runDir: waiting.runDir },
      cwd,
      scheduler: { workers: 1 },
    });
    expect(resumed.status).toBe("success");
    if (resumed.status !== "success") {
      throw new Error(`${resumed.failure.code}: ${resumed.failure.message}`);
    }
    expect(resumed.output).toEqual({ doneAfterJoin: true });
    expect(branchRuns).toBe(2);
  });

  it("resumes a failed invoked stage without re-dispatching the completed earlier stage", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-invocation-resume-stage-"));
    let promptDispatches = 0;
    let shouldFail = true;
    const firstStep = step({ id: "resume-stage-first" })
      .prompt<{ value: number }, { value: number }>("First stage work.", {
        output: { value: "number" },
        adapter: async ({ messages, tools }) => {
          if (messages.length === 1) {
            return;
          }
          promptDispatches += 1;
          await tools[0]?.call({ value: 10 });
        },
      })
      .do((output: { value: number }) => done({ value: output.value + 1 }));
    const FirstStage = defineWorkflow<{ value: number }, { value: number }>({
      id: "resume-stage-first-workflow",
      inputShape: { value: "number" },
      outputShape: { value: "number" },
      start(input) {
        return firstStep(input);
      },
    });
    const secondStep = step({ id: "resume-stage-second" }).do((input: { value: number }) => {
      if (shouldFail) {
        throw new Error("second stage failed");
      }
      return done({ value: input.value + 1 });
    });
    const SecondStage = defineWorkflow<{ value: number }, { value: number }>({
      id: "resume-stage-second-workflow",
      inputShape: { value: "number" },
      outputShape: { value: "number" },
      start(input) {
        return secondStep(input);
      },
    });
    const boundary = step({ id: "resume-stage-boundary" }).do((input: { value: number }) =>
      FirstStage(input).post((output) =>
        step({ id: "resume-stage-boundary-second" }).do((next: { value: number }) =>
          SecondStage(next),
        )(output),
      ),
    );
    const workflow: Workflow<{ value: number }, PlainObject> = {
      id: "invocation-resume-composition",
      inputShape: { value: "number" },
      start(input) {
        return boundary(input);
      },
    };

    const failed = await runWorkflow({
      workflow,
      input: { value: 1 },
      runName: "invocation-resume-stage",
      cwd,
    });
    expect(failed.status).toBe("failure");
    expect(promptDispatches).toBe(1);

    shouldFail = false;
    const resumed = await runWorkflow({
      workflow,
      resume: { runDir: failed.runDir },
      cwd,
    });
    expect(resumed.status).toBe("success");
    if (resumed.status !== "success") {
      throw new Error(`${resumed.failure.code}: ${resumed.failure.message}`);
    }
    expect(resumed.output).toEqual({ value: 12 });
    expect(promptDispatches).toBe(1);
    expect(countEvents(resumed.events, "step.started", "resume-stage-first")).toBe(1);
  });

  it("retries a failed stage without re-dispatching completed earlier stages", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-invocation-retry-stage-"));
    let firstDispatches = 0;
    let shouldFail = true;
    const firstStep = step({ id: "retry-stage-first" })
      .prompt<{ value: number }, { value: number }>("First stage work.", {
        output: { value: "number" },
        adapter: async ({ messages, tools }) => {
          if (messages.length === 1) {
            return;
          }
          firstDispatches += 1;
          await tools[0]?.call({ value: 41 });
        },
      })
      .do((output: { value: number }) => done({ value: output.value }));
    const FirstStage = defineWorkflow<{ value: number }, { value: number }>({
      id: "retry-stage-first-workflow",
      inputShape: { value: "number" },
      outputShape: { value: "number" },
      start(input) {
        return firstStep(input);
      },
    });
    const failingStep = step({ id: "retry-stage-second" }).do((input: { value: number }) => {
      if (shouldFail) {
        return fail({ code: "stage_failed", message: "second stage failed" });
      }
      return done({ value: input.value + 1 });
    });
    const SecondStage = defineWorkflow<{ value: number }, { value: number }>({
      id: "retry-stage-second-workflow",
      inputShape: { value: "number" },
      outputShape: { value: "number" },
      start(input) {
        return failingStep(input);
      },
    });
    const boundary = step({ id: "retry-stage-boundary" }).do((input: { value: number }) =>
      FirstStage(input).post((output) =>
        step({ id: "retry-stage-boundary-2" }).do((next: { value: number }) => SecondStage(next))(
          output,
        ),
      ),
    );
    const workflow: Workflow<{ value: number }, PlainObject> = {
      id: "invocation-retry-composition",
      inputShape: { value: "number" },
      start(input) {
        return boundary(input);
      },
    };

    const failed = await runWorkflow({
      workflow,
      input: { value: 1 },
      runName: "invocation-retry",
      cwd,
    });
    expect(failed.status).toBe("failure");
    if (failed.status !== "failure") {
      throw new Error("expected stage failure");
    }
    expect(failed.failure.code).toBe("stage_failed");
    expect(firstDispatches).toBe(1);

    shouldFail = false;
    const retried = await runWorkflow({
      workflow,
      retry: { runDir: failed.runDir, kind: "manual" },
      cwd,
    });
    expect(retried.status).toBe("success");
    if (retried.status !== "success") {
      throw new Error(`${retried.failure.code}: ${retried.failure.message}`);
    }
    expect(retried.output).toEqual({ value: 42 });
    expect(firstDispatches).toBe(1);
    expect(countEvents(retried.events, "step.started", "retry-stage-first")).toBe(1);
  });
});
