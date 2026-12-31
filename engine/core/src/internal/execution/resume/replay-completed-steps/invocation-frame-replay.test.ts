import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";
import {
  defineWorkflow,
  done,
  type Event,
  jsonSchema,
  step,
  type Workflow,
} from "../../../../api/authoring.js";
import type { PlainObject } from "../../../../json/json.js";
import { createEvent } from "../../../run-store/events/events.js";
import {
  createReplayInvocationState,
  settleReplayContinuation,
} from "./invocation-frame-replay.js";
import { replayCompletedSteps } from "./replay-completed-steps.js";

const RUN_ID = "invocation-frame-replay-run";

function stepCompletedEvents(options: {
  readonly workflowId: string;
  readonly stepIds: readonly string[];
}): Event[] {
  const events: Event[] = [];
  options.stepIds.forEach((stepId, index) => {
    events.push(
      createEvent({
        runId: RUN_ID,
        workflowId: options.workflowId,
        stepId,
        type: "step.started",
        payload: { stepName: stepId },
      }),
      createEvent({
        runId: RUN_ID,
        workflowId: options.workflowId,
        stepId,
        type: "step.completed",
        payload: { output: { index } },
      }),
    );
  });
  return events;
}

function outputSchemaForValue() {
  return jsonSchema<{ value: number } & PlainObject>({
    type: "object",
    properties: { value: { type: "number" } },
    required: ["value"],
    additionalProperties: false,
  });
}

describe("invocation-frame replay state machine", () => {
  it("pops a done frame, validates its output, restores caller context, and runs its post", async () => {
    const observed: PlainObject[] = [];
    const postCalls: string[] = [];
    const state = createReplayInvocationState({
      context: {
        workflowId: "callee-workflow",
        workflowAgents: {},
        workflowOutputSchema: outputSchemaForValue(),
      },
      frames: [
        {
          workflowId: "caller-workflow",
          workflowAgents: { reviewer: { size: "small" } },
          invocationWorkflowId: "callee-workflow",
          postContinuation: async (output) => {
            observed.push(output);
            postCalls.push("callee-post");
            return done({ posted: output.value ?? 0 });
          },
        },
      ],
    });

    const settled = await settleReplayContinuation({ node: done({ value: 5 }), state });

    expect(settled.status).toBe("success");
    if (settled.status !== "success") {
      throw new Error(settled.failure.message);
    }
    expect(settled.node).toEqual({ kind: "done", output: { posted: 5 } });
    expect(observed).toEqual([{ value: 5 }]);
    expect(postCalls).toEqual(["callee-post"]);
    expect(state.frames).toEqual([]);
    expect(state.current.workflowId).toBe("caller-workflow");
    expect(state.current.workflowAgents).toEqual({ reviewer: { size: "small" } });
  });

  it("reports the invocation output schema failure with the live label", async () => {
    const state = createReplayInvocationState({
      context: {
        workflowId: "callee-workflow",
        workflowAgents: {},
        workflowOutputSchema: outputSchemaForValue(),
      },
      frames: [
        {
          workflowId: "caller-workflow",
          workflowAgents: {},
          invocationWorkflowId: "callee-workflow",
        },
      ],
    });

    const settled = await settleReplayContinuation({
      node: done({ value: "not-a-number" }),
      state,
    });

    expect(settled.status).toBe("failure");
    if (settled.status !== "failure") {
      throw new Error("expected output schema failure");
    }
    expect(settled.failure.code).toBe("validation_failed");
    expect(settled.failure.message).toContain(
      "invoked workflow callee-workflow output failed schema validation",
    );
  });

  it("turns a throwing post callback into the live post failure shape", async () => {
    const state = createReplayInvocationState({
      context: { workflowId: "callee-workflow", workflowAgents: {} },
      frames: [
        {
          workflowId: "caller-workflow",
          workflowAgents: {},
          invocationWorkflowId: "callee-workflow",
          postContinuation: () => {
            throw new Error("post broke");
          },
        },
      ],
    });

    const settled = await settleReplayContinuation({ node: done({}), state });

    expect(settled.status).toBe("failure");
    if (settled.status !== "failure") {
      throw new Error("expected post failure");
    }
    expect(settled.failure.code).toBe("step_execution_failed");
    expect(settled.failure.message).toContain(
      "workflow invocation post failed for callee-workflow: post broke",
    );
  });

  it("validates invocation input and pushes the callee context", async () => {
    const InnerWorkflow = defineWorkflow<{ value: number }, { value: number }>({
      id: "inner-workflow",
      inputShape: { value: "number" },
      outputShape: { value: "number" },
      agents: { worker: { size: "small" } },
      start(input) {
        return step({ id: "inner-work" }).do((current: { value: number }) =>
          done({ value: current.value + 1 }),
        )(input);
      },
    });
    const state = createReplayInvocationState({
      context: {
        workflowId: "caller-workflow",
        workflowAgents: {},
        workflowOutputSchema: outputSchemaForValue(),
      },
    });

    const settled = await settleReplayContinuation({
      node: InnerWorkflow({ value: 3 }),
      state,
    });

    expect(settled.status).toBe("success");
    if (settled.status !== "success") {
      throw new Error(settled.failure.message);
    }
    expect(settled.node).toMatchObject({ kind: "step", config: { id: "inner-work" } });
    expect(state.frames).toHaveLength(1);
    expect(state.frames[0]).toMatchObject({
      workflowId: "caller-workflow",
      invocationWorkflowId: "inner-workflow",
    });
    expect(state.current).toMatchObject({
      workflowId: "inner-workflow",
      workflowAgents: { worker: { size: "small" } },
    });

    const badState = createReplayInvocationState({
      context: { workflowId: "caller-workflow", workflowAgents: {} },
    });
    const invalid = await settleReplayContinuation({
      node: InnerWorkflow({ value: "bad" as unknown as number }),
      state: badState,
    });
    expect(invalid.status).toBe("failure");
    if (invalid.status !== "failure") {
      throw new Error("expected invocation input failure");
    }
    expect(invalid.failure.code).toBe("validation_failed");
    expect(invalid.failure.message).toContain(
      "invoked workflow inner-workflow input failed schema validation",
    );
  });
});

describe("replayCompletedSteps through sequential invocation frames", () => {
  function sequentialWorkflow(options: {
    readonly firstOutput?: { readonly value: string | number };
  }) {
    const firstStep = step({ id: "first-step" }).do((input: { value: number }) =>
      done(options.firstOutput ?? { value: input.value + 1 }),
    );
    const firstStage = defineWorkflow<{ value: number }, { value: number | string }>({
      id: "stage-first",
      inputShape: { value: "number" },
      outputShape: { value: "number" },
      start(input) {
        return firstStep(input);
      },
    });
    const secondStep = step({ id: "second-step" }).do((input: { value: number }) =>
      step({ id: "second-target" }).do(() => done({ value: input.value + 1 }))({}),
    );
    const secondStage = defineWorkflow<{ value: number }, { value: number }>({
      id: "stage-second",
      inputShape: { value: "number" },
      outputShape: { value: "number" },
      start(input) {
        return secondStep(input);
      },
    });
    const firstBoundary = step({ id: "first-boundary" }).do((input: { value: number }) =>
      firstStage(input).post((output) => secondStage({ value: Number(output.value) })),
    );
    const workflow: Workflow<{ value: number }, PlainObject> = {
      id: "sequential-composition",
      inputShape: { value: "number" },
      start(input) {
        return firstBoundary(input);
      },
    };
    return { workflow, firstStage, secondStage };
  }

  it("reconstructs the invocation frame stack and caller post chain", async () => {
    const runDir = await mkdtemp(join(tmpdir(), "trailstep-core-frame-replay-"));
    const { workflow, firstStage, secondStage } = sequentialWorkflow({});
    const events = [
      ...stepCompletedEvents({ workflowId: workflow.id, stepIds: ["first-boundary"] }),
      ...stepCompletedEvents({ workflowId: firstStage.id, stepIds: ["first-step"] }),
    ];

    const replay = await replayCompletedSteps({
      workflow,
      events,
      input: { value: 1 },
      targetStepId: "second-step",
      runDir,
    });

    expect(replay.status).toBe("success");
    if (replay.status !== "success") {
      throw new Error(`${replay.failure.code}: ${replay.failure.message}`);
    }
    expect(replay.node.config.id).toBe("second-step");
    expect(replay.invocationFrames).toHaveLength(1);
    expect(replay.invocationFrames[0]?.invocationWorkflowId).toBe(secondStage.id);
    expect(replay.workflowContext.workflowId).toBe(secondStage.id);
  });

  it("scopes duplicate step ids to their invocation frame workflow", async () => {
    const runDir = await mkdtemp(join(tmpdir(), "trailstep-core-frame-scope-"));
    const firstStep = step({ id: "shared-step" }).do((input: { value: number }) =>
      done({ value: input.value + 1 }),
    );
    const firstStage = defineWorkflow<{ value: number }, { value: number }>({
      id: "stage-scope-first",
      inputShape: { value: "number" },
      outputShape: { value: "number" },
      start(input) {
        return firstStep(input);
      },
    });
    const secondStep = step({ id: "shared-step" }).do((input: { value: number }) =>
      step({ id: "scope-target" }).do(() => done({ value: input.value + 1 }))({}),
    );
    const secondStage = defineWorkflow<{ value: number }, { value: number }>({
      id: "stage-scope-second",
      inputShape: { value: "number" },
      outputShape: { value: "number" },
      start(input) {
        return secondStep(input);
      },
    });
    const boundary = step({ id: "scope-boundary" }).do((input: { value: number }) =>
      firstStage(input).post((output) => secondStage({ value: output.value })),
    );
    const workflow: Workflow<{ value: number }, PlainObject> = {
      id: "scope-composition",
      inputShape: { value: "number" },
      start(input) {
        return boundary(input);
      },
    };
    const events = [
      ...stepCompletedEvents({ workflowId: workflow.id, stepIds: ["scope-boundary"] }),
      ...stepCompletedEvents({ workflowId: firstStage.id, stepIds: ["shared-step"] }),
      ...stepCompletedEvents({ workflowId: secondStage.id, stepIds: ["shared-step"] }),
    ];

    const replay = await replayCompletedSteps({
      workflow,
      events,
      input: { value: 1 },
      targetStepId: "scope-target",
      runDir,
    });

    expect(replay.status).toBe("success");
    if (replay.status !== "success") {
      throw new Error(`${replay.failure.code}: ${replay.failure.message}`);
    }
    expect(replay.node.config.id).toBe("scope-target");
    expect(replay.workflowContext.workflowId).toBe(secondStage.id);
  });

  it("fails replay on an invocation output schema mismatch", async () => {
    const runDir = await mkdtemp(join(tmpdir(), "trailstep-core-frame-output-schema-"));
    const { workflow, firstStage } = sequentialWorkflow({ firstOutput: { value: "oops" } });
    const events = [
      ...stepCompletedEvents({ workflowId: workflow.id, stepIds: ["first-boundary"] }),
      ...stepCompletedEvents({ workflowId: firstStage.id, stepIds: ["first-step"] }),
    ];

    const replay = await replayCompletedSteps({
      workflow,
      events,
      input: { value: 1 },
      targetStepId: "second-step",
      runDir,
    });

    expect(replay.status).toBe("failure");
    if (replay.status !== "failure") {
      throw new Error("expected invocation output schema failure");
    }
    expect(replay.failure.code).toBe("validation_failed");
    expect(replay.failure.message).toContain(
      "invoked workflow stage-first output failed schema validation",
    );
  });

  it("surfaces a throwing invocation post as a replay failure", async () => {
    const runDir = await mkdtemp(join(tmpdir(), "trailstep-core-frame-post-throw-"));
    const firstStep = step({ id: "first-post-throw" }).do((input: { value: number }) =>
      done({ value: input.value + 1 }),
    );
    const firstStage = defineWorkflow<{ value: number }, { value: number }>({
      id: "stage-post-throw",
      inputShape: { value: "number" },
      outputShape: { value: "number" },
      start(input) {
        return firstStep(input);
      },
    });
    const boundary = step({ id: "post-throw-boundary" }).do((input: { value: number }) =>
      firstStage(input).post(() => {
        throw new Error("post callback broke");
      }),
    );
    const workflow: Workflow<{ value: number }, PlainObject> = {
      id: "post-throw-composition",
      inputShape: { value: "number" },
      start(input) {
        return boundary(input);
      },
    };
    const events = [
      ...stepCompletedEvents({ workflowId: workflow.id, stepIds: ["post-throw-boundary"] }),
      ...stepCompletedEvents({ workflowId: firstStage.id, stepIds: ["first-post-throw"] }),
    ];

    const replay = await replayCompletedSteps({
      workflow,
      events,
      input: { value: 1 },
      targetStepId: "unreached-target",
      runDir,
    });

    expect(replay.status).toBe("failure");
    if (replay.status !== "failure") {
      throw new Error("expected post throw failure");
    }
    expect(replay.failure.code).toBe("step_execution_failed");
    expect(replay.failure.message).toContain(
      "workflow invocation post failed for stage-post-throw: post callback broke",
    );
  });
});
