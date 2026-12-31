import type { authoring } from "@trailstep/core";
import { describe, expect, it } from "vitest";

import {
  attributeCompositionFailure,
  compositionFailureForResult,
  compositionStageOutputStatus,
  stageOutputStatusFailure,
} from "./composition-failure.js";
import type { CompiledCompositionStage } from "./saved-flow-types.js";

type Event = authoring.Event;
type Failure = authoring.Failure;

function stage(overrides: Partial<CompiledCompositionStage> = {}): CompiledCompositionStage {
  return {
    stageId: "first",
    ref: "pkg#first",
    boundaryStepId: "stage-first-12345678-input",
    proxyWorkflowId: "flow://suite#first@12345678",
    resolvedWorkflowId: "pkg#first",
    digest: "12345678",
    ...overrides,
  };
}

function event(overrides: Partial<Event>): Event {
  return {
    id: overrides.id ?? `evt-${Math.random().toString(36).slice(2)}`,
    runId: "run-1",
    workflowId: "flow://suite",
    timestamp: "2026-01-01T00:00:00.000Z",
    schemaVersion: "v0",
    type: "step.started",
    payload: {},
    ...overrides,
  } as Event;
}

function boundaryStarted(stageMap: CompiledCompositionStage, compositionId = "flow://suite") {
  return event({
    workflowId: compositionId,
    stepId: stageMap.boundaryStepId,
    type: "step.started",
  });
}

function workflowFailed(failure: Failure, compositionId = "flow://suite"): Event {
  return event({
    workflowId: compositionId,
    type: "workflow.failed",
    payload: { failure },
  });
}

const FIRST = stage();
const SECOND = stage({
  stageId: "second",
  ref: "pkg#second",
  boundaryStepId: "stage-second-abcdef12-input",
  proxyWorkflowId: "flow://suite#second@abcdef12",
  resolvedWorkflowId: "pkg#second",
  digest: "abcdef12",
});
const STAGES = [FIRST, SECOND] as const;

describe("composition failure helpers", () => {
  it("classifies blocked and cancelled stage outputs only", () => {
    expect(compositionStageOutputStatus({ status: "blocked" })).toBe("blocked");
    expect(compositionStageOutputStatus({ status: "cancelled" })).toBe("cancelled");
    expect(compositionStageOutputStatus({ status: "completed" })).toBeUndefined();
    expect(compositionStageOutputStatus("blocked")).toBeUndefined();
  });

  it("builds a bounded typed stage-output failure", () => {
    const failure = stageOutputStatusFailure({
      compositionId: "flow://suite",
      stage: FIRST,
      status: "blocked",
      output: { status: "blocked", summary: "x".repeat(1000) },
    });
    expect(failure.failure.code).toBe("composition_stage_failed");
    expect(failure.failure.details).toMatchObject({
      composition: "flow://suite",
      stepId: "first",
      ref: "pkg#first",
      stageStatus: "blocked",
      failure: { code: "blocked" },
    });
    const details = failure.failure.details as {
      failure: { message: string };
    };
    expect(details.failure.message.length).toBeLessThanOrEqual(300);
    expect(failure.failure.message.length).toBeLessThanOrEqual(600);
  });

  it("preserves own typed composition failures without rewrapping", () => {
    const ownFailure: Failure = {
      code: "composition_stage_failed",
      message: "own blocked",
      details: {
        composition: "flow://suite",
        stepId: "first",
        ref: "pkg#first",
        stageStatus: "blocked",
        failure: { code: "blocked", message: "blocked output" },
      },
    };
    const result = {
      status: "failure",
      failure: ownFailure,
      events: [boundaryStarted(FIRST), workflowFailed(ownFailure)],
    };
    const wrapper = compositionFailureForResult(result, {
      compositionId: "flow://suite",
      stages: STAGES,
    });
    expect(wrapper).toBeInstanceOf(Error);
    expect(wrapper?.code).toBe("composition_stage_failed");
    expect(wrapper?.message).toBe(ownFailure.message);
    expect(wrapper?.details).toEqual(ownFailure.details);

    const boundaryFailure: Failure = {
      code: "composition_boundary_invalid",
      message: "bad boundary",
      details: { composition: "flow://suite", stepId: "first", field: "x", from: "input.x" },
    };
    const boundaryWrapper = compositionFailureForResult(
      {
        status: "failure",
        failure: boundaryFailure,
        events: [boundaryStarted(FIRST), workflowFailed(boundaryFailure)],
      },
      { compositionId: "flow://suite", stages: STAGES },
    );
    expect(boundaryWrapper?.code).toBe("composition_boundary_invalid");
    expect(boundaryWrapper?.details).toEqual(boundaryFailure.details);
  });

  it("wraps a runtime stage failure attributed through the boundary timeline", () => {
    const underlying: Failure = { code: "stage_boom", message: "stage exploded" };
    const events = [
      boundaryStarted(FIRST),
      event({ workflowId: FIRST.proxyWorkflowId, stepId: "inner-work", type: "step.started" }),
      event({
        workflowId: FIRST.proxyWorkflowId,
        stepId: "inner-work",
        type: "step.failed",
        payload: { failure: underlying },
      }),
      workflowFailed(underlying),
    ];
    const wrapper = compositionFailureForResult(
      { status: "failure", failure: underlying, events },
      { compositionId: "flow://suite", stages: STAGES },
    );
    expect(wrapper?.code).toBe("composition_stage_failed");
    expect(wrapper?.details).toEqual({
      composition: "flow://suite",
      stepId: "first",
      ref: "pkg#first",
      failure: { code: "stage_boom", message: "stage exploded" },
    });
    expect(wrapper?.message).toContain("flow://suite");
    expect(wrapper?.message).toContain("first");
    expect(wrapper?.message).toContain("pkg#first");
    expect(wrapper?.message).toContain("stage_boom");
  });

  it("attributes nested inner-composition failures to the enclosing outer stage", () => {
    const innerFailure: Failure = {
      code: "composition_stage_failed",
      message: "inner stage blocked",
      details: {
        composition: "flow://inner",
        stepId: "inner-step",
        ref: "pkg#inner",
        stageStatus: "blocked",
        failure: { code: "blocked", message: "inner blocked" },
      },
    };
    const events = [
      boundaryStarted(FIRST, "flow://suite"),
      boundaryStarted(FIRST, "flow://inner"),
      event({ workflowId: "flow://inner", stepId: "inner-step", type: "step.started" }),
      workflowFailed(innerFailure, "flow://inner"),
      workflowFailed(innerFailure, "flow://suite"),
    ];
    const wrapper = compositionFailureForResult(
      { status: "failure", failure: innerFailure, events },
      { compositionId: "flow://suite", stages: STAGES },
    );
    expect(wrapper?.code).toBe("composition_stage_failed");
    expect(wrapper?.details).toMatchObject({
      composition: "flow://suite",
      stepId: "first",
      ref: "pkg#first",
      stageStatus: "blocked",
      failure: { code: "composition_stage_failed", message: "inner stage blocked" },
    });
  });

  it("returns undefined for non-composition, non-failure and unattributable failures", () => {
    const failure: Failure = { code: "x", message: "boom" };
    expect(
      compositionFailureForResult({ status: "failure", failure, events: [] }, undefined),
    ).toBeUndefined();
    for (const status of ["success", "waiting", "cancelled"]) {
      expect(
        compositionFailureForResult(
          { status, events: [boundaryStarted(FIRST), workflowFailed(failure)] },
          { compositionId: "flow://suite", stages: STAGES },
        ),
      ).toBeUndefined();
    }
    expect(
      compositionFailureForResult(
        {
          status: "failure",
          failure,
          events: [event({ type: "workflow.started" }), workflowFailed(failure)],
        },
        { compositionId: "flow://suite", stages: STAGES },
      ),
    ).toBeUndefined();
    expect(
      compositionFailureForResult(
        {
          status: "failure",
          failure,
          events: [boundaryStarted(FIRST)],
        },
        { compositionId: "flow://suite", stages: STAGES },
      ),
    ).toBeUndefined();
  });

  it("attributes to the last entered stage and clears on the output step", () => {
    const underlying: Failure = { code: "second_boom", message: "second failed" };
    const beforeOutput = [
      boundaryStarted(FIRST),
      event({ workflowId: FIRST.boundaryStepId, stepId: "work-first", type: "step.completed" }),
      event({ workflowId: "flow://suite", stepId: SECOND.boundaryStepId, type: "step.started" }),
      event({
        workflowId: "flow://suite",
        stepId: "stage-second-abcdef12-input",
        type: "step.completed",
      }),
      workflowFailed(underlying),
    ];
    expect(attributeCompositionFailure(beforeOutput, underlying, STAGES, "flow://suite")).toEqual(
      SECOND,
    );

    const afterOutputStarted = [
      ...beforeOutput.slice(0, -1),
      event({
        workflowId: "flow://suite",
        stepId: "composition-output-00000000",
        type: "step.started",
      }),
      workflowFailed(underlying),
    ];
    expect(
      attributeCompositionFailure(afterOutputStarted, underlying, STAGES, "flow://suite"),
    ).toBeUndefined();
  });

  it("ignores events after the matching failure event", () => {
    const underlying: Failure = { code: "first_boom", message: "first failed" };
    const events = [boundaryStarted(FIRST), workflowFailed(underlying), boundaryStarted(SECOND)];
    expect(attributeCompositionFailure(events, underlying, STAGES, "flow://suite")).toEqual(FIRST);
  });
});
