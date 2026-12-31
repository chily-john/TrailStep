import { mkdtemp, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { authoring, PlainObject } from "@trailstep/core";
import {
  authoring as coreAuthoring,
  readRunEvents,
  requestCancellation,
  runWorkflow,
  TrailStepFailureError,
} from "@trailstep/core";
import { describe, expect, it } from "vitest";

import { CliCommandError } from "../../command-contract/command-contract.js";
import {
  compileSavedFlowComposition,
  savedFlowDescriptorDigest,
  validateCompositionRunInput,
} from "./composition.js";
import { compositionFailureForResult } from "./composition-failure.js";
import { validateSavedFlowDescriptor } from "./descriptor.js";

const FROM = "$from";

type Workflow = authoring.Workflow<PlainObject, PlainObject>;
const { defineWorkflow, done, parallel, step } = coreAuthoring;

async function tempDir(prefix: string): Promise<string> {
  return mkdtemp(join(tmpdir(), prefix));
}

async function captureCliError(run: () => unknown): Promise<CliCommandError> {
  try {
    await run();
  } catch (error) {
    if (error instanceof CliCommandError) {
      return error;
    }
    throw error;
  }
  throw new Error("Expected CliCommandError.");
}

async function compile(
  compositionId: string,
  raw: unknown,
  stages: Record<
    string,
    { readonly id: string; readonly workflow: Workflow; readonly nestedDescriptorDigest?: string }
  >,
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

function simpleStage(
  workflowId: string,
  stepId: string,
  onRun: (input: PlainObject) => PlainObject,
): Workflow {
  return defineWorkflow<PlainObject, PlainObject>({
    id: workflowId,
    inputShape: { value: "number" },
    outputShape: { value: "number" },
    start(input) {
      return step({ id: stepId }).do((stepInput: PlainObject) => done(onRun(stepInput)))(input);
    },
  });
}

describe("composition runtime", () => {
  it("runs stages in order with default pass-through and durable stage identities", async () => {
    const cwd = await tempDir("trailstep-composition-sequence-");
    const order: string[] = [];
    const stages = {
      "flow://test#first": {
        id: "flow://test#first",
        workflow: simpleStage("first-wf", "work-first", (input) => {
          order.push("first");
          return { value: (input.value as number) + 1 };
        }),
      },
      "flow://test#second": {
        id: "flow://test#second",
        workflow: simpleStage("second-wf", "work-second", (input) => {
          order.push("second");
          return { value: (input.value as number) * 2 };
        }),
      },
    };
    const compiled = await compile(
      "flow://sequence",
      {
        schemaVersion: 1,
        steps: [
          { id: "first", use: "flow://test#first" },
          { id: "second", use: "flow://test#second" },
        ],
      },
      stages,
    );
    const result = await runWorkflow({
      workflow: compiled.workflow,
      input: { value: 2 },
      runName: "composition-sequence",
      cwd,
    });
    expect(result.status).toBe("success");
    if (result.status !== "success") {
      throw new Error(result.failure.message);
    }
    expect(order).toEqual(["first", "second"]);
    expect(result.output).toEqual({ value: 6 });

    const firstCompiled = compiled.composition.stages[0];
    const secondCompiled = compiled.composition.stages[1];
    expect(firstCompiled).toBeDefined();
    expect(secondCompiled).toBeDefined();
    if (firstCompiled === undefined || secondCompiled === undefined) {
      throw new Error("expected two compiled stages");
    }
    expect(firstCompiled.boundaryStepId).toMatch(/^stage-first-[0-9a-f]{8}-input$/u);
    expect(firstCompiled.proxyWorkflowId).toBe(`flow://sequence#first@${firstCompiled.digest}`);
    expect(
      result.events.some(
        (event) =>
          event.type === "step.started" &&
          event.workflowId === "flow://sequence" &&
          event.stepId === firstCompiled.boundaryStepId,
      ),
    ).toBe(true);
    expect(
      result.events.some(
        (event) =>
          event.type === "step.started" &&
          event.workflowId === firstCompiled.proxyWorkflowId &&
          event.stepId === "work-first",
      ),
    ).toBe(true);
    expect(
      result.events.some(
        (event) =>
          event.type === "step.started" &&
          event.workflowId === "flow://sequence" &&
          event.stepId === secondCompiled.boundaryStepId,
      ),
    ).toBe(true);
    expect(
      result.events.some(
        (event) =>
          event.type === "step.completed" &&
          event.workflowId === "flow://sequence" &&
          event.stepId?.startsWith("composition-output-") === true,
      ),
    ).toBe(true);
  });

  it("supports whole/field mapping, explicit replacement of pass-through and output mapping", async () => {
    const cwd = await tempDir("trailstep-composition-mapping-");
    const receivedFirst: PlainObject[] = [];
    const receivedSecond: PlainObject[] = [];
    const first = defineWorkflow<PlainObject, PlainObject>({
      id: "mapping-first",
      start(input) {
        return step({ id: "mapping-first-work" }).do((stepInput: PlainObject) => {
          receivedFirst.push(stepInput);
          return done({
            summary: `${stepInput.scope as string}-${stepInput.count as number}`,
            detail: { value: 7 },
          });
        })(input);
      },
    });
    const second = defineWorkflow<PlainObject, PlainObject>({
      id: "mapping-second",
      start(input) {
        return step({ id: "mapping-second-work" }).do((stepInput: PlainObject) => {
          receivedSecond.push(stepInput);
          return done({
            answer: `${stepInput.wholeField as string}:${stepInput.deepValue as number}`,
          });
        })(input);
      },
    });
    const compiled = await compile(
      "flow://mapping",
      {
        schemaVersion: 1,
        inputSchema: {
          type: "object",
          properties: {
            scope: { type: "string" },
            count: { type: "integer" },
            optional: { type: "string" },
          },
          required: ["scope", "count"],
          additionalProperties: false,
        },
        steps: [
          {
            id: "first",
            use: "mapping#first",
            input: {
              scope: { [FROM]: "input.scope" },
              count: { [FROM]: "input.count" },
              literal: { copied: true, nested: { [FROM]: "input.scope" } },
            },
          },
          {
            id: "second",
            use: "mapping#second",
            input: {
              wholeField: { [FROM]: "steps.first.summary" },
              deepValue: { [FROM]: "steps.first.detail.value" },
            },
          },
        ],
        output: {
          result: { [FROM]: "steps.second.answer" },
          originalScope: { [FROM]: "input.scope" },
        },
      },
      {
        "mapping#first": { id: "mapping#first", workflow: first },
        "mapping#second": { id: "mapping#second", workflow: second },
      },
    );
    const result = await runWorkflow({
      workflow: compiled.workflow,
      input: { scope: "src", count: 2 },
      runName: "composition-mapping",
      cwd,
    });
    expect(result.status).toBe("success");
    if (result.status !== "success") {
      throw new Error(result.failure.message);
    }
    expect(receivedFirst).toEqual([
      { scope: "src", count: 2, literal: { copied: true, nested: { [FROM]: "input.scope" } } },
    ]);
    expect(receivedSecond).toEqual([{ wholeField: "src-2", deepValue: 7 }]);
    expect(result.output).toEqual({ result: "src-2:7", originalScope: "src" });
  });

  it("validates pre-run statically and leaves no run artifacts on failure", async () => {
    const cwd = await tempDir("trailstep-composition-preflight-");
    const stages = {
      "stage#one": {
        id: "stage#one",
        workflow: defineWorkflow<PlainObject, PlainObject>({
          id: "stage-one-preflight",
          inputShape: { count: "number", scope: "string" },
          start() {
            return done({ ok: true });
          },
        }),
      },
    };
    const unresolved = await captureCliError(() =>
      compile(
        "flow://preflight-missing",
        { schemaVersion: 1, steps: [{ id: "a", use: "missing#ref" }] },
        stages,
      ),
    );
    expect(unresolved.code).toBe("composition_ref_unresolved");

    const compiled = await compile(
      "flow://preflight",
      {
        schemaVersion: 1,
        inputSchema: {
          type: "object",
          properties: { scope: { type: "string" }, count: { type: "integer" } },
          required: ["scope", "count"],
          additionalProperties: false,
        },
        steps: [
          {
            id: "one",
            use: "stage#one",
            input: { scope: { [FROM]: "input.scope" }, count: { [FROM]: "input.scope" } },
          },
        ],
      },
      stages,
    );

    const invalidInput = await captureCliError(() =>
      validateCompositionRunInput(compiled.workflow, { scope: 5, count: 1 }),
    );
    expect(invalidInput.code).toBe("validation_failed");

    const invalidBoundary = await captureCliError(() =>
      validateCompositionRunInput(compiled.workflow, { scope: "src", count: 5 }),
    );
    expect(invalidBoundary.code).toBe("composition_boundary_invalid");
    expect(invalidBoundary.details).toMatchObject({
      composition: "flow://preflight",
      stepId: "one",
      ref: "stage#one",
    });
    await expect(readdir(join(cwd, ".trailstep"))).rejects.toThrow();
  });

  it("keeps CLI composition input coercion while rejecting mapped string-for-integer at runtime", async () => {
    const cwd = await tempDir("trailstep-composition-noncoercing-");
    const received: PlainObject[] = [];
    const first = defineWorkflow<PlainObject, PlainObject>({
      id: "noncoercing-first",
      start() {
        return step({ id: "noncoercing-first-work" }).do(() =>
          done({ count: "5", label: "mapped" }),
        )();
      },
    });
    const second = defineWorkflow<PlainObject, PlainObject>({
      id: "noncoercing-second",
      inputShape: { count: "number" },
      start(input) {
        return step({ id: "noncoercing-second-work" }).do((stepInput: PlainObject) => {
          received.push(stepInput);
          return done({ ok: true });
        })(input);
      },
    });
    const compiled = await compile(
      "flow://noncoercing",
      {
        schemaVersion: 1,
        inputSchema: {
          type: "object",
          properties: { value: { type: "integer" } },
          required: ["value"],
          additionalProperties: false,
        },
        steps: [
          { id: "first", use: "first#wf" },
          {
            id: "second",
            use: "second#wf",
            input: { count: { [FROM]: "steps.first.count" } },
          },
        ],
      },
      {
        "first#wf": { id: "first#wf", workflow: first },
        "second#wf": { id: "second#wf", workflow: second },
      },
    );
    expect(() => validateCompositionRunInput(compiled.workflow, { value: "7" })).not.toThrow();
    const result = await runWorkflow({
      workflow: compiled.workflow,
      input: { value: "7" },
      runName: "composition-noncoercing",
      cwd,
    });
    expect(result.status).toBe("failure");
    if (result.status !== "failure") {
      throw new Error("expected failure");
    }
    expect(result.failure.code).toBe("composition_boundary_invalid");
    expect(result.failure.details).toMatchObject({
      composition: "flow://noncoercing",
      stepId: "second",
      ref: "second#wf",
    });
    expect(received).toEqual([]);
  });

  it("reports dynamic missing mapping paths with bounded event payloads", async () => {
    const cwd = await tempDir("trailstep-composition-bounded-");
    const first = defineWorkflow<PlainObject, PlainObject>({
      id: "bounded-first",
      start() {
        return step({ id: "bounded-first-work" }).do(() => done({ present: "ok" }))();
      },
    });
    const second = defineWorkflow<PlainObject, PlainObject>({
      id: "bounded-second",
      inputShape: {
        p0: "number",
        p1: "number",
        p2: "number",
        p3: "number",
        p4: "number",
        p5: "number",
        p6: "number",
        p7: "number",
        p8: "number",
        p9: "number",
        p10: "number",
        p11: "number",
      },
      start() {
        return done({ ok: true });
      },
    });
    const mapping: Record<string, unknown> = {};
    for (let index = 0; index < 12; index += 1) {
      mapping[`p${index}`] = { [FROM]: "steps.first.present" };
    }
    const compiled = await compile(
      "flow://bounded",
      {
        schemaVersion: 1,
        steps: [
          { id: "first", use: "first#wf" },
          { id: "second", use: "second#wf", input: mapping },
        ],
      },
      {
        "first#wf": { id: "first#wf", workflow: first },
        "second#wf": { id: "second#wf", workflow: second },
      },
    );
    const result = await runWorkflow({
      workflow: compiled.workflow,
      input: {},
      runName: "composition-bounded",
      cwd,
    });
    expect(result.status).toBe("failure");
    if (result.status !== "failure") {
      throw new Error("expected failure");
    }
    expect(result.failure.code).toBe("composition_boundary_invalid");
    const details = result.failure.details as {
      diagnostics: { path: string; message: string }[];
    };
    expect(details.diagnostics).toHaveLength(8);
    expect(details.diagnostics.every((item) => item.message.length <= 240)).toBe(true);
    const failedEvent = result.events.find(
      (event) =>
        event.type === "step.failed" &&
        event.stepId === compiled.composition.stages[1]?.boundaryStepId,
    );
    expect(failedEvent).toBeDefined();
    expect(JSON.stringify(failedEvent?.payload).length).toBeLessThan(6000);
  });

  it.each([
    ["blocked", "intermediate"],
    ["blocked", "final"],
    ["cancelled", "intermediate"],
    ["cancelled", "final"],
  ] as const)(
    "fails %s stage output at the %s boundary with composition_stage_failed",
    async (status, position) => {
      const cwd = await tempDir(`trailstep-composition-${status}-${position}-`);
      let laterRuns = 0;
      const statusStage = defineWorkflow<PlainObject, PlainObject>({
        id: `status-${status}-${position}`,
        outputShape: { status: "string", summary: "string" },
        start() {
          return step({ id: `status-work-${position}` }).do(() =>
            done({ status, summary: `${status} summary` }),
          )();
        },
      });
      const laterStage = defineWorkflow<PlainObject, PlainObject>({
        id: `later-${position}`,
        start() {
          return step({ id: "later-work" }).do(() => {
            laterRuns += 1;
            return done({ ok: true });
          })();
        },
      });
      const steps =
        position === "intermediate"
          ? [
              { id: "first", use: "status#wf" },
              { id: "second", use: "later#wf" },
            ]
          : [
              { id: "first", use: "later#wf" },
              { id: "second", use: "status#wf" },
            ];
      const compiled = await compile(
        `flow://${status}-${position}`,
        { schemaVersion: 1, steps },
        {
          "status#wf": { id: "status#wf", workflow: statusStage },
          "later#wf": { id: "later#wf", workflow: laterStage },
        },
      );
      const result = await runWorkflow({
        workflow: compiled.workflow,
        input: {},
        runName: `${status}-${position}`,
        cwd,
      });
      expect(result.status).toBe("failure");
      if (result.status !== "failure") {
        throw new Error("expected failure");
      }
      expect(result.failure.code).toBe("composition_stage_failed");
      expect(result.failure.details).toMatchObject({
        composition: `flow://${status}-${position}`,
        stepId: position === "intermediate" ? "first" : "second",
        ref: "status#wf",
        stageStatus: status,
        failure: { code: status, message: `${status} summary` },
      });
      expect(laterRuns).toBe(position === "intermediate" ? 0 : 1);
      const wrapper = compositionFailureForResult(result, compiled.composition);
      expect(wrapper?.code).toBe("composition_stage_failed");
      expect(wrapper?.details).toEqual(result.failure.details);
    },
  );

  it("leaves external whole-run cancellation as cancelled with no later stage", async () => {
    const cwd = await tempDir("trailstep-composition-external-cancel-");
    let release: (() => void) | undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let enteredStage: (() => void) | undefined;
    const entered = new Promise<void>((resolve) => {
      enteredStage = resolve;
    });
    let laterRuns = 0;
    const stageOne = defineWorkflow<PlainObject, PlainObject>({
      id: "cancel-stage-one",
      start() {
        return step({ id: "cancel-stage-one-work" }).do(async () => {
          enteredStage?.();
          await gate;
          return done({ value: 1 });
        })();
      },
    });
    const stageTwo = defineWorkflow<PlainObject, PlainObject>({
      id: "cancel-stage-two",
      start() {
        return step({ id: "cancel-stage-two-work" }).do(() => {
          laterRuns += 1;
          return done({ value: 2 });
        })();
      },
    });
    const compiled = await compile(
      "flow://external-cancel",
      {
        schemaVersion: 1,
        steps: [
          { id: "one", use: "one#wf" },
          { id: "two", use: "two#wf" },
        ],
      },
      {
        "one#wf": { id: "one#wf", workflow: stageOne },
        "two#wf": { id: "two#wf", workflow: stageTwo },
      },
    );
    const runsRoot = join(cwd, "runs");
    const runPromise = runWorkflow({
      workflow: compiled.workflow,
      input: {},
      runName: "external-cancel",
      cwd,
      runsRoot,
    });
    await entered;
    const runDir = join(runsRoot, "external-cancel");
    await requestCancellation(runDir, "external cancel");
    release?.();
    const result = await runPromise;
    expect(result.status).toBe("cancelled");
    expect(laterRuns).toBe(0);
    expect(compositionFailureForResult(result, compiled.composition)).toBeUndefined();
    const events = await readRunEvents(runDir);
    expect(events.at(-1)?.type).toBe("workflow.cancelled");
    expect(
      events.some((event) => event.stepId === compiled.composition.stages[1]?.boundaryStepId),
    ).toBe(false);
  });

  it("attributes nested flow:// stage and parallel branch failures to the outer stage", async () => {
    const cwd = await tempDir("trailstep-composition-nested-failure-");
    const innerBlocked = defineWorkflow<PlainObject, PlainObject>({
      id: "inner-blocked-workflow",
      outputShape: { status: "string", summary: "string" },
      start() {
        return step({ id: "inner-blocked-work" }).do(() =>
          done({ status: "blocked", summary: "inner blocked" }),
        )();
      },
    });
    const innerDescriptor = validateSavedFlowDescriptor({
      schemaVersion: 1,
      steps: [{ id: "inner-step", use: "inner#wf" }],
    });
    const innerCompiled = await compileSavedFlowComposition({
      compositionId: "flow://inner",
      descriptor: innerDescriptor,
      resolveStage: async () => ({ id: "inner#wf", workflow: innerBlocked }),
    });
    const outer = await compile(
      "flow://outer",
      { schemaVersion: 1, steps: [{ id: "nested", use: "flow://inner" }] },
      {
        "flow://inner": {
          id: "flow://inner",
          workflow: innerCompiled.workflow,
          nestedDescriptorDigest: savedFlowDescriptorDigest(innerDescriptor),
        },
      },
    );
    const result = await runWorkflow({
      workflow: outer.workflow,
      input: {},
      runName: "nested-failure",
      cwd,
    });
    expect(result.status).toBe("failure");
    if (result.status !== "failure") {
      throw new Error("expected failure");
    }
    expect(result.failure.code).toBe("composition_stage_failed");
    expect(result.failure.details).toMatchObject({ composition: "flow://inner" });
    const wrapper = compositionFailureForResult(result, outer.composition);
    expect(wrapper?.code).toBe("composition_stage_failed");
    expect(wrapper?.details).toMatchObject({
      composition: "flow://outer",
      stepId: "nested",
      ref: "flow://inner",
      stageStatus: "blocked",
      failure: { code: "composition_stage_failed" },
    });

    const parallelCwd = await tempDir("trailstep-composition-parallel-failure-");
    const failingBranch = step({ id: "parallel-failing-branch" }).do(() => {
      throw new TrailStepFailureError({ code: "branch_boom", message: "branch exploded" });
    });
    const siblingBranch = step({ id: "parallel-sibling-branch" }).do(() => done({ ok: true }));
    const parallelStage = defineWorkflow<PlainObject, PlainObject>({
      id: "parallel-stage-workflow",
      start() {
        return parallel<PlainObject>([failingBranch({}), siblingBranch({})]);
      },
    });
    const parallelOuter = await compile(
      "flow://parallel-outer",
      { schemaVersion: 1, steps: [{ id: "parallel-stage", use: "parallel#wf" }] },
      { "parallel#wf": { id: "parallel#wf", workflow: parallelStage } },
    );
    const parallelResult = await runWorkflow({
      workflow: parallelOuter.workflow,
      input: {},
      runName: "parallel-failure",
      cwd: parallelCwd,
    });
    expect(parallelResult.status).toBe("failure");
    if (parallelResult.status !== "failure") {
      throw new Error("expected failure");
    }
    expect(parallelResult.failure.code).toBe("branch_boom");
    const branchEvent = parallelResult.events.find(
      (event) => event.stepId === "parallel-failing-branch" && event.type === "step.started",
    );
    expect(branchEvent?.workflowId).toBe(parallelOuter.composition.stages[0]?.proxyWorkflowId);
    const parallelWrapper = compositionFailureForResult(parallelResult, parallelOuter.composition);
    expect(parallelWrapper?.code).toBe("composition_stage_failed");
    expect(parallelWrapper?.details).toMatchObject({
      composition: "flow://parallel-outer",
      stepId: "parallel-stage",
      ref: "parallel#wf",
      failure: { code: "branch_boom", message: "branch exploded" },
    });
  });

  it("propagates stage-declared agent/retry/timeout policy to stage parallel branches", async () => {
    const cwd = await tempDir("trailstep-composition-stage-policy-");
    const dispatches = { count: 0 };
    const agents: NonNullable<Workflow["agents"]> = { reviewer: { size: "small" } };
    const retry: NonNullable<Workflow["retry"]> = { maxAttempts: 3, retryOn: "always" };
    const promptBranch = step({ id: "policy-prompt-branch" })
      .prompt<PlainObject, PlainObject>("Stage work.", {
        output: { value: "number" },
        agent: "reviewer",
        adapter: async ({ messages, tools }) => {
          if (messages.length === 1) {
            return;
          }
          dispatches.count += 1;
          if (dispatches.count === 1) {
            throw new Error("first attempt failed");
          }
          await tools[0]?.call({ value: 1 });
        },
      })
      .do((output: { value: number }) => done({ value: output.value + 1 }));
    const siblingBranch = step({ id: "policy-sibling" }).do(() => done({ value: 0 }));
    const wrappedRetryStage = defineWorkflow<PlainObject, PlainObject>({
      id: "policy-stage-wrapped",
      inputShape: { value: "number" },
      agents,
      retry,
      start(input) {
        return parallel<PlainObject>([promptBranch(input), siblingBranch(input)]);
      },
    });
    const compiled = await compile(
      "flow://policy",
      { schemaVersion: 1, steps: [{ id: "policy", use: "policy#wf" }] },
      { "policy#wf": { id: "policy#wf", workflow: wrappedRetryStage } },
    );
    const result = await runWorkflow({
      workflow: compiled.workflow,
      input: { value: 1 },
      runName: "composition-policy",
      cwd,
      scheduler: { workers: 2 },
    });
    expect(result.status).toBe("success");
    expect(dispatches.count).toBe(2);
    const branchStarted = result.events.find(
      (event) => event.type === "step.started" && event.stepId === "policy-prompt-branch",
    );
    expect(branchStarted?.workflowId).toBe(compiled.composition.stages[0]?.proxyWorkflowId);

    const timeoutCwd = await tempDir("trailstep-composition-stage-timeout-");
    const slowBranch = step({ id: "timeout-slow-branch" }).do(async () => {
      await new Promise((resolve) => setTimeout(resolve, 120));
      return done({ slow: true });
    });
    const timeoutStage = defineWorkflow<PlainObject, PlainObject>({
      id: "timeout-stage-workflow",
      inputShape: { value: "number" },
      timeout: 30,
      start() {
        return parallel<PlainObject>([slowBranch({})]);
      },
    });
    const timeoutCompiled = await compile(
      "flow://timeout",
      { schemaVersion: 1, steps: [{ id: "slow", use: "timeout#wf" }] },
      { "timeout#wf": { id: "timeout#wf", workflow: timeoutStage } },
    );
    const timedOut = await runWorkflow({
      workflow: timeoutCompiled.workflow,
      input: { value: 1 },
      runName: "composition-timeout",
      cwd: timeoutCwd,
      scheduler: { workers: 1 },
    });
    expect(timedOut.status).toBe("failure");
    if (timedOut.status !== "failure") {
      throw new Error("expected timeout failure");
    }
    expect(timedOut.failure.code).toBe("step_timeout");
    const timeoutWrapper = compositionFailureForResult(timedOut, timeoutCompiled.composition);
    expect(timeoutWrapper?.code).toBe("composition_stage_failed");
    expect(timeoutWrapper?.details).toMatchObject({
      composition: "flow://timeout",
      stepId: "slow",
      ref: "timeout#wf",
      failure: { code: "step_timeout" },
    });
  });
});
