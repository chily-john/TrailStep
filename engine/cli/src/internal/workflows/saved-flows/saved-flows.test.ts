import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { authoring, PlainObject } from "@trailstep/core";
import { authoring as coreAuthoring, runWorkflow, TrailStepFailureError } from "@trailstep/core";
import { describe, expect, it } from "vitest";

import { CliCommandError } from "../../command-contract/command-contract.js";
import {
  compileSavedFlowComposition,
  compositionFailureForResult,
  validateSavedFlowDescriptor,
} from "./saved-flows.js";

const FROM = "$from";

type Workflow = authoring.Workflow<PlainObject, PlainObject>;
const { defineWorkflow, done, parallel, step } = coreAuthoring;

async function tempDir(prefix: string): Promise<string> {
  return mkdtemp(join(tmpdir(), prefix));
}

async function answerWait(
  runDir: string,
  artifactPaths: { readonly answerFile: string },
  answer: PlainObject,
): Promise<void> {
  await writeFile(join(runDir, artifactPaths.answerFile), `${JSON.stringify(answer)}\n`, "utf8");
}

async function compile(
  compositionId: string,
  raw: unknown,
  stages: Record<string, { readonly id: string; readonly workflow: Workflow }>,
) {
  const descriptor = validateSavedFlowDescriptor(raw);
  return compileSavedFlowComposition({
    compositionId,
    descriptor,
    resolveStage: async (ref) => {
      const stage = stages[ref];
      if (stage === undefined) {
        throw new CliCommandError("composition_ref_unresolved", `Unresolved ref ${ref}`, {
          details: { ref },
        });
      }
      return stage;
    },
  });
}

function countingStage(options: {
  readonly workflowId: string;
  readonly stepId: string;
  readonly counter: { count: number };
  readonly wait?: { readonly id: string; readonly message: string };
}): Workflow {
  const promptStep = step({ id: options.stepId })
    .prompt<PlainObject, PlainObject>("Stage work.", {
      output: { value: "number" },
      adapter: async ({ messages, tools }) => {
        if (messages.length === 1) {
          return;
        }
        options.counter.count += 1;
        await tools[0]?.call({ value: 1 });
      },
    })
    .do((output: { value: number }) => done({ value: output.value + 1 }));
  const waitStep =
    options.wait === undefined
      ? undefined
      : step({ id: `${options.stepId}-wait` })
          .wait({
            id: options.wait.id,
            kind: "input",
            message: options.wait.message,
            output: { approved: "boolean" },
          })
          .do((input: PlainObject) => {
            const waits = (input as { readonly waits?: Record<string, PlainObject> }).waits;
            expect(waits?.[options.wait?.id ?? ""]?.approved).toBe(true);
            return promptStep(input);
          });
  return defineWorkflow<PlainObject, PlainObject>({
    id: options.workflowId,
    inputShape: { value: "number" },
    outputShape: { value: "number" },
    start(input) {
      return waitStep === undefined ? promptStep(input) : waitStep(input);
    },
  });
}

describe("composition durability", () => {
  it("waits in a middle stage, answers, continues and does not re-dispatch completed stages", async () => {
    const cwd = await tempDir("trailstep-composition-wait-");
    const counters = {
      first: { count: 0 },
      middle: { count: 0 },
      last: { count: 0 },
    };
    const compiled = await compile(
      "flow://wait-composition",
      {
        schemaVersion: 1,
        steps: [
          { id: "first", use: "first#wf" },
          { id: "middle", use: "middle#wf" },
          { id: "last", use: "last#wf" },
        ],
      },
      {
        "first#wf": {
          id: "first#wf",
          workflow: countingStage({
            workflowId: "wait-stage-first",
            stepId: "work-first",
            counter: counters.first,
          }),
        },
        "middle#wf": {
          id: "middle#wf",
          workflow: countingStage({
            workflowId: "wait-stage-middle",
            stepId: "work-middle",
            counter: counters.middle,
            wait: { id: "approval", message: "Approve middle stage?" },
          }),
        },
        "last#wf": {
          id: "last#wf",
          workflow: countingStage({
            workflowId: "wait-stage-last",
            stepId: "work-last",
            counter: counters.last,
          }),
        },
      },
    );

    const waiting = await runWorkflow({
      workflow: compiled.workflow,
      input: { value: 1 },
      runName: "composition-wait",
      cwd,
    });
    expect(waiting.status).toBe("waiting");
    if (waiting.status !== "waiting") {
      throw new Error("expected waiting");
    }
    expect(counters).toEqual({
      first: { count: 1 },
      middle: { count: 0 },
      last: { count: 0 },
    });
    await answerWait(waiting.runDir, waiting.wait.artifactPaths, { approved: true });

    const resumed = await runWorkflow({
      workflow: compiled.workflow,
      continue: { runDir: waiting.runDir },
      cwd,
    });
    expect(resumed.status).toBe("success");
    if (resumed.status !== "success") {
      throw new Error(`${resumed.failure.code}: ${resumed.failure.message}`);
    }
    expect(counters).toEqual({
      first: { count: 1 },
      middle: { count: 1 },
      last: { count: 1 },
    });
    expect(
      resumed.events.filter(
        (event) => event.type === "step.started" && event.stepId === "work-first",
      ),
    ).toHaveLength(1);
    const resumedStart = resumed.events.findIndex((event) => event.type === "workflow.resumed");
    expect(resumedStart).toBeGreaterThanOrEqual(0);
    const firstBoundary = compiled.composition.stages[0]?.boundaryStepId;
    expect(
      resumed.events
        .slice(resumedStart + 1)
        .some(
          (event) =>
            (event.type === "step.started" || event.type === "step.completed") &&
            (event.stepId === "work-first" || event.stepId === firstBoundary),
        ),
    ).toBe(false);
  });

  it("resumes a failed stage without re-dispatching the completed earlier stage", async () => {
    const cwd = await tempDir("trailstep-composition-resume-stage-");
    const firstCounter = { count: 0 };
    const lastCounter = { count: 0 };
    let secondRuns = 0;
    let shouldFail = true;
    const secondStage = defineWorkflow<PlainObject, PlainObject>({
      id: "resume-stage-second",
      inputShape: { value: "number" },
      outputShape: { value: "number" },
      start(input) {
        return step({ id: "resume-stage-second-work" }).do((stepInput: PlainObject) => {
          secondRuns += 1;
          if (shouldFail) {
            throw new TrailStepFailureError({
              code: "second_stage_failed",
              message: "second stage failed",
            });
          }
          return done({ value: (stepInput.value as number) + 1 });
        })(input);
      },
    });
    const compiled = await compile(
      "flow://resume-composition",
      {
        schemaVersion: 1,
        steps: [
          { id: "first", use: "first#wf" },
          { id: "second", use: "second#wf" },
          { id: "last", use: "last#wf" },
        ],
      },
      {
        "first#wf": {
          id: "first#wf",
          workflow: countingStage({
            workflowId: "resume-stage-first",
            stepId: "work-resume-first",
            counter: firstCounter,
          }),
        },
        "second#wf": { id: "second#wf", workflow: secondStage },
        "last#wf": {
          id: "last#wf",
          workflow: countingStage({
            workflowId: "resume-stage-last",
            stepId: "work-resume-last",
            counter: lastCounter,
          }),
        },
      },
    );

    const failed = await runWorkflow({
      workflow: compiled.workflow,
      input: { value: 1 },
      runName: "composition-resume",
      cwd,
    });
    expect(failed.status).toBe("failure");
    if (failed.status !== "failure") {
      throw new Error("expected failure");
    }
    expect(failed.failure.code).toBe("second_stage_failed");
    expect(firstCounter.count).toBe(1);
    expect(secondRuns).toBe(1);
    expect(lastCounter.count).toBe(0);
    const failedWrapper = compositionFailureForResult(failed, compiled.composition);
    expect(failedWrapper?.code).toBe("composition_stage_failed");
    expect(failedWrapper?.details).toMatchObject({
      composition: "flow://resume-composition",
      stepId: "second",
      ref: "second#wf",
      failure: { code: "second_stage_failed", message: "second stage failed" },
    });

    shouldFail = false;
    const resumed = await runWorkflow({
      workflow: compiled.workflow,
      resume: { runDir: failed.runDir },
      cwd,
    });
    expect(resumed.status).toBe("success");
    if (resumed.status !== "success") {
      throw new Error(`${resumed.failure.code}: ${resumed.failure.message}`);
    }
    expect(firstCounter.count).toBe(1);
    expect(secondRuns).toBe(2);
    expect(lastCounter.count).toBe(1);
    expect(
      resumed.events.filter(
        (event) => event.type === "step.started" && event.stepId === "work-resume-first",
      ),
    ).toHaveLength(1);
    const resumedStart = resumed.events.findIndex((event) => event.type === "workflow.resumed");
    expect(
      resumed.events
        .slice(resumedStart + 1)
        .some(
          (event) =>
            (event.type === "step.started" || event.type === "step.completed") &&
            (event.stepId === "work-resume-first" ||
              event.stepId === compiled.composition.stages[0]?.boundaryStepId),
        ),
    ).toBe(false);
  });

  it("fails closed when a descriptor edit changes the compiled stage graph, while description-only edits resume", async () => {
    const cwd = await tempDir("trailstep-composition-edited-replay-");
    const firstCounter = { count: 0 };
    let secondRuns = 0;
    let shouldFail = true;
    const secondStage = defineWorkflow<PlainObject, PlainObject>({
      id: "edited-second-stage",
      inputShape: { value: "number" },
      outputShape: { value: "number" },
      start(input) {
        return step({ id: "edited-second-work" }).do((stepInput: PlainObject) => {
          secondRuns += 1;
          if (shouldFail) {
            throw new TrailStepFailureError({
              code: "edited_stage_failed",
              message: "edited stage failed",
            });
          }
          return done({ value: (stepInput.value as number) + 1 });
        })(input);
      },
    });
    const stages = {
      "first#wf": {
        id: "first#wf",
        workflow: countingStage({
          workflowId: "edited-first-stage",
          stepId: "edited-first-work",
          counter: firstCounter,
        }),
      },
      "second#wf": { id: "second#wf", workflow: secondStage },
    };
    const originalDescriptor = {
      schemaVersion: 1,
      description: "Original description",
      steps: [
        { id: "first", use: "first#wf" },
        { id: "second", use: "second#wf" },
      ],
    };
    const original = await compile("flow://edited", originalDescriptor, stages);
    const failed = await runWorkflow({
      workflow: original.workflow,
      input: { value: 1 },
      runName: "composition-edited",
      cwd,
    });
    expect(failed.status).toBe("failure");
    if (failed.status !== "failure") {
      throw new Error("expected failure");
    }
    expect(firstCounter.count).toBe(1);
    expect(secondRuns).toBe(1);

    const edited = await compile(
      "flow://edited",
      {
        ...originalDescriptor,
        steps: [
          { id: "first", use: "first#wf" },
          {
            id: "second",
            use: "second#wf",
            input: { value: { [FROM]: "steps.first.value" } },
          },
        ],
      },
      stages,
    );
    expect(edited.composition.stages[1]?.boundaryStepId).not.toBe(
      original.composition.stages[1]?.boundaryStepId,
    );
    shouldFail = false;
    const mismatch = await runWorkflow({
      workflow: edited.workflow,
      resume: { runDir: failed.runDir },
      cwd,
    });
    expect(mismatch.status).toBe("failure");
    if (mismatch.status !== "failure") {
      throw new Error("expected fail-closed replay");
    }
    expect(mismatch.failure.code).toBe("resume_step_id_drift");
    expect(firstCounter.count).toBe(1);
    expect(secondRuns).toBe(1);

    const descriptionOnly = await compile(
      "flow://edited",
      { ...originalDescriptor, description: "Description-only edit" },
      stages,
    );
    expect(descriptionOnly.composition).toEqual(original.composition);
    const resumed = await runWorkflow({
      workflow: descriptionOnly.workflow,
      resume: { runDir: failed.runDir },
      cwd,
    });
    expect(resumed.status).toBe("success");
    expect(firstCounter.count).toBe(1);
    expect(secondRuns).toBe(2);
  });

  it("resumes a nested stage parallel wait through wait-answer-continue", async () => {
    const cwd = await tempDir("trailstep-composition-stage-parallel-wait-");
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
    const StageParallel = defineWorkflow<PlainObject, PlainObject>({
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
    const compiled = await compile(
      "flow://stage-parallel-wait",
      { schemaVersion: 1, steps: [{ id: "parallel-stage", use: "parallel#wf" }] },
      { "parallel#wf": { id: "parallel#wf", workflow: StageParallel } },
    );
    const waiting = await runWorkflow({
      workflow: compiled.workflow,
      input: { value: 1 },
      runName: "composition-stage-parallel-wait",
      cwd,
      scheduler: { workers: 1 },
    });
    expect(waiting.status).toBe("waiting");
    if (waiting.status !== "waiting") {
      throw new Error("expected waiting");
    }
    expect(quickRuns).toBe(1);
    expect(waitRuns).toBe(0);
    await answerWait(waiting.runDir, waiting.wait.artifactPaths, { approved: true });
    const resumed = await runWorkflow({
      workflow: compiled.workflow,
      continue: { runDir: waiting.runDir },
      cwd,
      scheduler: { workers: 1 },
    });
    expect(resumed.status).toBe("success");
    if (resumed.status !== "success") {
      throw new Error(`${resumed.failure.code}: ${resumed.failure.message}`);
    }
    expect(resumed.output).toEqual({ value: "quick,waited" });
    expect(quickRuns).toBe(1);
    expect(waitRuns).toBe(1);
    expect(waitPromptRuns).toBe(1);
    const event = resumed.events.find(
      (entry) => entry.type === "step.started" && entry.stepId === "parallel-wait-branch",
    );
    expect(event?.workflowId).toBe(compiled.composition.stages[0]?.proxyWorkflowId);
  });

  it("wraps a stage output schema failure as composition_stage_failed", async () => {
    const cwd = await tempDir("trailstep-composition-output-schema-");
    const badOutputStage = defineWorkflow<PlainObject, PlainObject>({
      id: "bad-output-stage",
      outputShape: { value: "number" },
      start() {
        return step({ id: "bad-output-work" }).do(() => done({ value: "not-a-number" }))();
      },
    });
    const compiled = await compile(
      "flow://output-schema",
      { schemaVersion: 1, steps: [{ id: "bad", use: "bad#wf" }] },
      { "bad#wf": { id: "bad#wf", workflow: badOutputStage } },
    );
    const result = await runWorkflow({
      workflow: compiled.workflow,
      input: {},
      runName: "composition-output-schema",
      cwd,
    });
    expect(result.status).toBe("failure");
    if (result.status !== "failure") {
      throw new Error("expected failure");
    }
    const wrapper = compositionFailureForResult(result, compiled.composition);
    expect(wrapper?.code).toBe("composition_stage_failed");
    expect(wrapper?.details).toMatchObject({
      composition: "flow://output-schema",
      stepId: "bad",
      ref: "bad#wf",
    });
  });
});
