import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";
import {
  absoluteDone,
  absoluteFail,
  defineWorkflow,
  done,
  type Event,
  fail,
  jsonSchema,
  parallel,
  type Schema,
  step,
  type Workflow,
} from "../../../../api/authoring.js";
import { type PlainObject, type Result, runWorkflow } from "../../../../index.js";

function withoutBranchStateEvents<T extends { readonly type: string }>(
  events: readonly T[],
): readonly T[] {
  return events.filter(
    (event) => event.type !== "branch.created" && event.type !== "branch.statusChanged",
  );
}

describe("runWorkflow failure paths", () => {
  it("fails invalid workflow input before the first step starts", async () => {
    const cwd = await testCwd();
    const objectWithValue = valueSchema();
    const workflow: Workflow<{ value: number }, { value: number }> = {
      id: "invalid-workflow-input-workflow",
      input: objectWithValue,
      output: objectWithValue,
      start(input) {
        return step({
          id: "not-started",
        }).do((stepInput) => done(stepInput))(input);
      },
    };

    const result = await runWorkflow({
      workflow,
      input: { value: "bad" } as unknown as { value: number },
      runName: "invalid-workflow-input",
      cwd,
    });

    expectFailure(result, "validation_failed", "workflow input failed schema validation");
    expect(withoutBranchStateEvents(result.events).map((event) => event.type)).toEqual([
      "workflow.started",
      "workflow.failed",
    ]);
    expect(withoutBranchStateEvents(result.events)[1]).toMatchObject({
      schemaVersion: "v0",
      payload: { failure: result.failure },
    });
    await expectPersistedEventTypes(result.runDir, ["workflow.started", "workflow.failed"]);
  });

  it("emits step.failed and workflow.failed when a step output violates its schema", async () => {
    const cwd = await testCwd();
    const objectWithValue = valueSchema();
    const workflow: Workflow<{ value: number }, { value: number }> = {
      id: "invalid-step-output-workflow",
      inputShape: objectWithValue,
      outputShape: objectWithValue,
      agents: { assistant: { size: "tiny" } },
      start(input) {
        return step({
          id: "break-output",
        })
          .prompt(() => "Return a value.", {
            output: objectWithValue,
            agent: "assistant",
            adapter: async (request) => {
              await request.tools[0]?.call({ value: "not-a-number" } as unknown as {
                value: number;
              });
            },
          })
          .do((output) => done(output))(input);
      },
    };

    const result = await runWorkflow({
      workflow,
      input: { value: 1 },
      runName: "invalid-step-output",
      cwd,
    });

    expectFailure(
      result,
      "validation_failed",
      "agent step break-output submit_output failed schema validation",
    );
    expect(withoutBranchStateEvents(result.events).map((event) => event.type)).toEqual([
      "workflow.started",
      "step.started",
      "step.failed",
      "workflow.failed",
    ]);
    expect(withoutBranchStateEvents(result.events)[2]).toMatchObject({
      schemaVersion: "v0",
      stepId: "break-output",
      payload: { failure: result.failure },
    });
    expect(withoutBranchStateEvents(result.events)[3]).toMatchObject({
      schemaVersion: "v0",
      payload: { failure: result.failure },
    });
    await expectPersistedEventTypes(
      result.runDir,
      withoutBranchStateEvents(result.events).map((event) => event.type),
    );
  });

  it("emits workflow.failed when workflow output violates its schema", async () => {
    const cwd = await testCwd();
    const objectWithValue = valueSchema();
    const objectWithName = nameSchema();
    const workflow: Workflow<{ value: number }, { name: string }> = {
      id: "invalid-workflow-output-workflow",
      inputShape: objectWithValue,
      outputShape: objectWithName,
      start(input) {
        return step({
          id: "produce-value",
        }).do((stepInput) => done(stepInput as unknown as { name: string }))(input);
      },
    };

    const result = await runWorkflow({
      workflow,
      input: { value: 1 },
      runName: "invalid-workflow-output",
      cwd,
    });

    expectFailure(result, "validation_failed", "workflow output failed schema validation");
    expect(withoutBranchStateEvents(result.events).map((event) => event.type)).toEqual([
      "workflow.started",
      "step.started",
      "step.completed",
      "workflow.failed",
    ]);
    expect(withoutBranchStateEvents(result.events)[3]).toMatchObject({
      payload: { failure: result.failure },
    });
  });

  it("fails clearly when workflow.start returns an invalid node", async () => {
    const cwd = await testCwd();
    const workflow: Workflow<{ value: number }, { value: number }> = {
      id: "invalid-start-workflow",
      inputShape: { value: "number" },
      outputShape: { value: "number" },
      start: () => ({ nope: true }) as never,
    };

    const result = await runWorkflow({
      workflow,
      input: { value: 1 },
      runName: "invalid-start-node",
      cwd,
    });

    expectFailure(
      result,
      "invalid_continuation",
      "workflow.start for workflow invalid-start-workflow returned an invalid continuation node",
    );
    expect(withoutBranchStateEvents(result.events).map((event) => event.type)).toEqual([
      "workflow.started",
      "workflow.failed",
    ]);
  });

  it("validates invoked workflow input shape", async () => {
    const cwd = await testCwd();
    const SomeWorkflow = defineWorkflow<{ value: number }, { value: number }>({
      id: "invoked-input-validation-workflow",
      inputShape: { value: "number" },
      outputShape: { value: "number" },
      start: (input) => done(input),
    });
    const workflow: Workflow<{ value: number }, { value: number }> = {
      id: "parent-invalid-invocation-input-workflow",
      inputShape: { value: "number" },
      outputShape: { value: "number" },
      start: () => SomeWorkflow({ value: "bad" } as unknown as { value: number }),
    };

    const result = await runWorkflow({
      workflow,
      input: { value: 1 },
      runName: "invalid-invocation-input",
      cwd,
    });

    expectFailure(
      result,
      "validation_failed",
      "invoked workflow invoked-input-validation-workflow input failed schema validation",
    );
    expect(withoutBranchStateEvents(result.events).map((event) => event.type)).toEqual([
      "workflow.started",
      "workflow.failed",
    ]);
  });

  it("validates invoked workflow output shape", async () => {
    const cwd = await testCwd();
    const SomeWorkflow = defineWorkflow<{ value: number }, { value: number }>({
      id: "invoked-output-validation-workflow",
      inputShape: { value: "number" },
      outputShape: { value: "number" },
      start: () => done({ value: "bad" } as unknown as { value: number }),
    });
    const workflow: Workflow<{ value: number }, { value: number }> = {
      id: "parent-invalid-invocation-output-workflow",
      inputShape: { value: "number" },
      outputShape: { value: "number" },
      start: (input) => SomeWorkflow(input),
    };

    const result = await runWorkflow({
      workflow,
      input: { value: 1 },
      runName: "invalid-invocation-output",
      cwd,
    });

    expectFailure(
      result,
      "validation_failed",
      "invoked workflow invoked-output-validation-workflow output failed schema validation",
    );
    expect(withoutBranchStateEvents(result.events).map((event) => event.type)).toEqual([
      "workflow.started",
      "workflow.failed",
    ]);
  });

  it("fails clearly when invocation post throws", async () => {
    const cwd = await testCwd();
    const SomeWorkflow = defineWorkflow<{ value: number }, { value: number }>({
      id: "throwing-on-done-child-workflow",
      inputShape: { value: "number" },
      outputShape: { value: "number" },
      start: (input) => done(input),
    });
    const workflow: Workflow<{ value: number }, { value: number }> = {
      id: "throwing-on-done-parent-workflow",
      inputShape: { value: "number" },
      outputShape: { value: "number" },
      start: (input) =>
        SomeWorkflow(input).post(() => {
          throw new Error("post blew up");
        }),
    };

    const result = await runWorkflow({
      workflow,
      input: { value: 1 },
      runName: "throwing-invocation-on-done",
      cwd,
    });

    expectFailure(result, "step_execution_failed", "workflow invocation post failed");
    expectFailure(result, "step_execution_failed", "throwing-on-done-child-workflow");
    expectFailure(result, "step_execution_failed", "post blew up");
    expect(withoutBranchStateEvents(result.events).map((event) => event.type)).toEqual([
      "workflow.started",
      "workflow.failed",
    ]);
  });

  it("fails the current branch when invocation post returns fail", async () => {
    const cwd = await testCwd();
    const SomeWorkflow = defineWorkflow<{ value: number }, { value: number }>({
      id: "failing-on-done-child-workflow",
      inputShape: { value: "number" },
      outputShape: { value: "number" },
      start: (input) => done(input),
    });
    const workflow: Workflow<{ value: number }, { value: number }> = {
      id: "failing-on-done-parent-workflow",
      inputShape: { value: "number" },
      outputShape: { value: "number" },
      start: (input) =>
        SomeWorkflow(input).post((output) => {
          return fail({
            code: "on_done_rejected",
            message: `Rejected value ${output.value}.`,
          });
        }),
    };

    const result = await runWorkflow({
      workflow,
      input: { value: 7 },
      runName: "failing-invocation-on-done",
      cwd,
    });

    expectFailure(result, "on_done_rejected", "Rejected value 7.");
    expect(withoutBranchStateEvents(result.events).map((event) => event.type)).toEqual([
      "workflow.started",
      "workflow.failed",
    ]);
  });

  it("labels invalid invocation post continuations with the invoked workflow id", async () => {
    const cwd = await testCwd();
    const SomeWorkflow = defineWorkflow<{ value: number }, { value: number }>({
      id: "invalid-on-done-child-workflow",
      inputShape: { value: "number" },
      outputShape: { value: "number" },
      start: (input) => done(input),
    });
    const workflow: Workflow<{ value: number }, { value: number }> = {
      id: "invalid-on-done-parent-workflow",
      inputShape: { value: "number" },
      outputShape: { value: "number" },
      start: (input) =>
        SomeWorkflow(input).post(() => {
          return { nope: true } as never;
        }),
    };

    const result = await runWorkflow({
      workflow,
      input: { value: 1 },
      runName: "invalid-invocation-on-done-continuation",
      cwd,
    });

    expectFailure(
      result,
      "invalid_continuation",
      "post for workflow invocation invalid-on-done-child-workflow returned an invalid continuation node",
    );
  });

  it("supports workflow.start returning an absolute done continuation", async () => {
    const cwd = await testCwd();
    const workflow: Workflow<{ value: number }, { value: number }> = {
      id: "start-absolute-done-workflow",
      inputShape: { value: "number" },
      outputShape: { value: "number" },
      start: (input) => absoluteDone(input),
    };

    const result = await runWorkflow({
      workflow,
      input: { value: 1 },
      runName: "start-absolute-done",
      cwd,
    });

    expect(result.status).toBe("success");
    if (result.status !== "success") {
      throw new Error(result.failure.message);
    }
    expect(result.output).toEqual({ value: 1 });
    expect(withoutBranchStateEvents(result.events).map((event) => event.type)).toEqual([
      "workflow.started",
      "workflow.completed",
    ]);
  });

  it("supports workflow.start returning an absolute fail continuation", async () => {
    const cwd = await testCwd();
    const workflow: Workflow<{ value: number }, { value: number }> = {
      id: "start-absolute-fail-workflow",
      inputShape: { value: "number" },
      outputShape: { value: "number" },
      start: () => absoluteFail({ code: "blocked", message: "Cannot continue." }),
    };

    const result = await runWorkflow({
      workflow,
      input: { value: 1 },
      runName: "start-absolute-fail",
      cwd,
    });

    expectFailure(result, "blocked", "Cannot continue.");
    expect(withoutBranchStateEvents(result.events).map((event) => event.type)).toEqual([
      "workflow.started",
      "workflow.failed",
    ]);
  });

  it("validates aggregate output when workflow.start returns parallel branches", async () => {
    const cwd = await testCwd();
    const SomeWorkflow = defineWorkflow<{ value: number }, { value: number }>({
      id: "array-invoked-workflow",
      inputShape: { value: "number" },
      outputShape: { value: "number" },
      start: (input) => done(input),
    });
    const SomeStep = step({ id: "array-step" }).do((input: { value: number }) => done(input));
    const workflow: Workflow<{ value: number }, { value: number }> = {
      id: "start-array-output-validation-workflow",
      inputShape: { value: "number" },
      outputShape: { value: "number" },
      start: (input) => parallel([SomeStep(input), SomeWorkflow(input)]),
    };

    const result = await runWorkflow({
      workflow,
      input: { value: 1 },
      runName: "start-array-output-validation",
      cwd,
    });

    expectFailure(result, "validation_failed", "workflow output failed schema validation");
  });

  it("fails clearly when a step continuation returns an invalid node", async () => {
    const cwd = await testCwd();
    const workflow: Workflow<{ value: number }, { value: number }> = {
      id: "invalid-step-continuation-workflow",
      inputShape: { value: "number" },
      outputShape: { value: "number" },
      start(input) {
        return step({
          id: "choose-next",
        })
          .do(() => ({ nope: true }) as never)
          .catch(() => done({ value: 0 }))(input);
      },
    };

    const result = await runWorkflow({
      workflow,
      input: { value: 1 },
      runName: "invalid-step-continuation",
      cwd,
    });

    expectFailure(
      result,
      "invalid_continuation",
      "step choose-next returned an invalid continuation node",
    );
    expect(withoutBranchStateEvents(result.events).map((event) => event.type)).toEqual([
      "workflow.started",
      "step.started",
      "step.completed",
      "step.failed",
      "workflow.failed",
    ]);
    expect(withoutBranchStateEvents(result.events)[3]).toMatchObject({
      stepId: "choose-next",
      payload: { failure: result.failure },
    });
  });

  it("supports a workflow invocation returned by a step continuation", async () => {
    const cwd = await testCwd();
    const SomeWorkflow = defineWorkflow<{ value: number }, { value: number }>({
      id: "step-invoked-workflow",
      inputShape: { value: "number" },
      outputShape: { value: "number" },
      start: (input) => done(input),
    });
    const workflow: Workflow<{ value: number }, { value: number }> = {
      id: "unsupported-step-continuation-workflow",
      inputShape: { value: "number" },
      outputShape: { value: "number" },
      start(input) {
        return step({ id: "choose-next" }).do(() => SomeWorkflow(input))(input);
      },
    };

    const result = await runWorkflow({
      workflow,
      input: { value: 1 },
      runName: "supported-step-continuation-invocation",
      cwd,
    });

    expect(result.status).toBe("success");
    if (result.status !== "success") {
      throw new Error(result.failure.message);
    }
    expect(result.output).toEqual({ value: 1 });
    expect(withoutBranchStateEvents(result.events).map((event) => event.type)).toEqual([
      "workflow.started",
      "step.started",
      "step.completed",
      "workflow.completed",
    ]);
  });

  it("supports a continuation array returned by a step continuation", async () => {
    const cwd = await testCwd();
    const SomeStep = step({ id: "array-child" }).do((input: { value: number }) => done(input));
    const workflow: Workflow<{ value: number }, PlainObject> = {
      id: "step-array-workflow",
      inputShape: { value: "number" },
      start(input) {
        return step({ id: "choose-next" }).do(() => [SomeStep(input)])(input);
      },
    };

    const result = await runWorkflow({
      workflow,
      input: { value: 1 },
      runName: "step-array",
      cwd,
    });

    expect(result.status).toBe("success");
    if (result.status !== "success") {
      throw new Error(result.failure.message);
    }
    expect(result.output).toMatchObject({
      status: "completed",
      branches: expect.any(Object),
    });
    expect(Object.values(result.output.branches ?? {})).toEqual(
      expect.arrayContaining([expect.objectContaining({ status: "done", output: { value: 1 } })]),
    );
  });

  it("routes a thrown step error through an error continuation to done", async () => {
    const cwd = await testCwd();
    const workflow: Workflow<{ value: number }, { status: string; summary: string }> = {
      id: "recover-thrown-step-error-workflow",
      inputShape: { value: "number" },
      outputShape: { status: "string", summary: "string" },
      start(input) {
        return step({
          id: "explode",
        })
          .do(() => {
            throw new Error("Boom");
          })
          .catch((error) => done({ status: "failed", summary: error.message }))(input);
      },
    };

    const result = await runWorkflow({
      workflow,
      input: { value: 1 },
      runName: "recover-thrown-step-error",
      cwd,
    });

    expect(result.status).toBe("success");
    if (result.status !== "success") {
      throw new Error("Expected workflow to recover through onError.");
    }
    expect(result.output).toEqual({ status: "failed", summary: "Boom" });
    expect(withoutBranchStateEvents(result.events).map((event) => event.type)).toEqual([
      "workflow.started",
      "step.started",
      "step.failed",
      "workflow.completed",
    ]);
    expect(withoutBranchStateEvents(result.events)[2]).toMatchObject({
      stepId: "explode",
      payload: { failure: { code: "step_execution_failed", message: "Boom" } },
    });
  });

  it("routes a prompt rendering error through onError", async () => {
    const cwd = await testCwd();
    const workflow: Workflow<{ value: number }, { status: string; summary: string }> = {
      id: "recover-prompt-render-error-workflow",
      inputShape: { value: "number" },
      outputShape: { status: "string", summary: "string" },
      agents: { assistant: { size: "tiny" } },
      start(input) {
        return step({
          id: "render-prompt",
        })
          .prompt(
            () => {
              throw new Error("Cannot render prompt");
            },
            {
              output: { answer: "string" },
              agent: "assistant",
              adapter: async (request) => {
                await request.tools[0]?.call({ answer: "unexpected" });
              },
            },
          )
          .do(() => done({ status: "unexpected", summary: "should not continue" }))
          .catch((error) => done({ status: "failed", summary: error.message }))(input);
      },
    };

    const result = await runWorkflow({
      workflow,
      input: { value: 1 },
      runName: "recover-prompt-render-error",
      cwd,
    });

    expect(result.status).toBe("success");
    if (result.status !== "success") {
      throw new Error("Expected workflow to recover through onError.");
    }
    expect(result.output).toEqual({ status: "failed", summary: "Cannot render prompt" });
    expect(withoutBranchStateEvents(result.events).map((event) => event.type)).toEqual([
      "workflow.started",
      "step.started",
      "step.failed",
      "workflow.completed",
    ]);
    expect(withoutBranchStateEvents(result.events)[2]).toMatchObject({
      stepId: "render-prompt",
      payload: { failure: { code: "step_execution_failed", message: "Cannot render prompt" } },
    });
  });

  it("fails clearly when an error continuation returns an invalid node", async () => {
    const cwd = await testCwd();
    const workflow: Workflow<{ value: number }, { value: number }> = {
      id: "invalid-error-continuation-workflow",
      inputShape: { value: "number" },
      outputShape: { value: "number" },
      start(input) {
        return step({
          id: "explode",
        })
          .do(() => {
            throw new Error("Boom");
          })
          .catch(() => ({ nope: true }) as never)(input);
      },
    };

    const result = await runWorkflow({
      workflow,
      input: { value: 1 },
      runName: "invalid-error-continuation",
      cwd,
    });

    expectFailure(
      result,
      "invalid_continuation",
      "error continuation for step explode returned an invalid continuation node",
    );
    expect(withoutBranchStateEvents(result.events).map((event) => event.type)).toEqual([
      "workflow.started",
      "step.started",
      "step.failed",
      "workflow.failed",
    ]);
    expect(withoutBranchStateEvents(result.events)[2]).toMatchObject({
      stepId: "explode",
      payload: { failure: { code: "step_execution_failed", message: "Boom" } },
    });
  });

  it("supports a workflow invocation returned by an error continuation", async () => {
    const cwd = await testCwd();
    const SomeWorkflow = defineWorkflow<{ value: number }, { value: number }>({
      id: "error-invoked-workflow",
      inputShape: { value: "number" },
      outputShape: { value: "number" },
      start: (input) => done(input),
    });
    const workflow: Workflow<{ value: number }, { value: number }> = {
      id: "unsupported-error-continuation-workflow",
      inputShape: { value: "number" },
      outputShape: { value: "number" },
      start(input) {
        return step({ id: "explode" })
          .do(() => {
            throw new Error("Boom");
          })
          .catch(() => SomeWorkflow(input))(input);
      },
    };

    const result = await runWorkflow({
      workflow,
      input: { value: 1 },
      runName: "supported-error-continuation-invocation",
      cwd,
    });

    expect(result.status).toBe("success");
    if (result.status !== "success") {
      throw new Error(result.failure.message);
    }
    expect(result.output).toEqual({ value: 1 });
    expect(withoutBranchStateEvents(result.events).map((event) => event.type)).toEqual([
      "workflow.started",
      "step.started",
      "step.failed",
      "workflow.completed",
    ]);
    expect(withoutBranchStateEvents(result.events)[2]).toMatchObject({
      stepId: "explode",
      payload: { failure: { code: "step_execution_failed", message: "Boom" } },
    });
  });

  it("supports a continuation array returned by an error continuation", async () => {
    const cwd = await testCwd();
    const SomeStep = step({ id: "error-array-child" }).do((input: { value: number }) =>
      done(input),
    );
    const workflow: Workflow<{ value: number }, PlainObject> = {
      id: "error-array-workflow",
      inputShape: { value: "number" },
      start(input) {
        return step({ id: "explode" })
          .do(() => {
            throw new Error("Boom");
          })
          .catch(() => [SomeStep(input)])(input);
      },
    };

    const result = await runWorkflow({
      workflow,
      input: { value: 1 },
      runName: "error-array",
      cwd,
    });

    expect(result.status).toBe("success");
    if (result.status !== "success") {
      throw new Error(result.failure.message);
    }
    expect(result.output).toMatchObject({
      status: "completed",
      branches: expect.any(Object),
    });
    expect(Object.values(result.output.branches ?? {})).toEqual(
      expect.arrayContaining([expect.objectContaining({ status: "done", output: { value: 1 } })]),
    );
  });

  it("fails clearly when a continuation working agent needs config but none was provided", async () => {
    const cwd = await testCwd();
    const workflow: Workflow<{ task: string }, { answer: string }> = {
      id: "missing-agent-config-workflow",
      inputShape: { task: "string" },
      outputShape: { answer: "string" },
      agents: { builder: { size: "small" } },
      start(input) {
        return step({
          id: "delegate",
        })
          .prompt(({ input: stepInput }) => `Answer ${stepInput.task}.`, {
            output: { answer: "string" },
            agent: "builder",
          })
          .do((output) => done(output))(input);
      },
    };
    const requests: unknown[] = [];

    const result = await runWorkflow({
      workflow,
      input: { task: "without config" },
      runName: "missing-agent-config",
      cwd,
      workingAgentProcessRunner: async (request) => {
        requests.push(request);
        throw new Error("working agent runner should not be called without config");
      },
    });

    expectFailure(result, "missing_agent_config", "Missing .trailstep/config.json");
    expectFailure(result, "missing_agent_config", "agent 'builder'");
    expect(requests).toEqual([]);
    expect(withoutBranchStateEvents(result.events).map((event) => event.type)).toEqual([
      "workflow.started",
      "step.started",
      "step.failed",
      "workflow.failed",
    ]);
  });

  it("converts thrown code-step errors to stable structured failures", async () => {
    const cwd = await testCwd();
    const objectWithValue = valueSchema();
    const workflow: Workflow<{ value: number }, { value: number }> = {
      id: "thrown-step-error-workflow",
      inputShape: objectWithValue,
      outputShape: objectWithValue,
      start(input) {
        return step({
          id: "explode",
        }).do(async () => {
          throw new Error("Boom from code step");
        })(input);
      },
    };

    const result = await runWorkflow({
      workflow,
      input: { value: 1 },
      runName: "thrown-step-error",
      cwd,
    });

    expectFailure(result, "step_execution_failed", "Boom from code step");
    expect(result.failure.details).toEqual({ name: "Error" });
    expect(withoutBranchStateEvents(result.events).map((event) => event.type)).toEqual([
      "workflow.started",
      "step.started",
      "step.failed",
      "workflow.failed",
    ]);
  });

  it("fails immediately via fail(...) without dispatching a step", async () => {
    const cwd = await testCwd();
    const workflow: Workflow<{ value: number }, { value: number }> = {
      id: "explicit-fail-workflow",
      inputShape: { value: "number" },
      outputShape: { value: "number" },
      start: () => fail({ code: "not_allowed", message: "This workflow always fails." }),
    };

    const result = await runWorkflow({
      workflow,
      input: { value: 1 },
      runName: "explicit-fail",
      cwd,
    });

    expectFailure(result, "not_allowed", "This workflow always fails.");
    expect(withoutBranchStateEvents(result.events).map((event) => event.type)).toEqual([
      "workflow.started",
      "workflow.failed",
    ]);
  });

  it("a step's onOutput can end the workflow via fail(...) with step-scoped failure metadata", async () => {
    const cwd = await testCwd();
    const objectWithValue = valueSchema();
    const workflow: Workflow<{ value: number }, { value: number }> = {
      id: "step-then-fail-workflow",
      inputShape: objectWithValue,
      outputShape: objectWithValue,
      start(input) {
        return step({
          id: "check",
        }).do((stepInput: { value: number }) =>
          stepInput.value < 0
            ? fail({ code: "negative_value", message: "value must not be negative" })
            : done(stepInput),
        )(input);
      },
    };

    const result = await runWorkflow({
      workflow,
      input: { value: -1 },
      runName: "step-then-fail",
      cwd,
    });

    expectFailure(result, "negative_value", "value must not be negative");
    expect(withoutBranchStateEvents(result.events).map((event) => event.type)).toEqual([
      "workflow.started",
      "step.started",
      "step.failed",
      "workflow.failed",
    ]);
    expect(withoutBranchStateEvents(result.events)[2]).toMatchObject({
      type: "step.failed",
      stepId: "check",
      payload: { failure: { code: "negative_value", message: "value must not be negative" } },
    });
  });
});

function valueSchema(): Schema<{ value: number }> {
  return jsonSchema<{ value: number }>({
    type: "object",
    properties: {
      value: { type: "number" },
    },
    required: ["value"],
    additionalProperties: false,
  });
}

function nameSchema(): Schema<{ name: string }> {
  return jsonSchema<{ name: string }>({
    type: "object",
    properties: {
      name: { type: "string" },
    },
    required: ["name"],
    additionalProperties: false,
  });
}

async function testCwd(): Promise<string> {
  return await mkdtemp(join(tmpdir(), "trailstep-core-runtime-failures-"));
}

function expectFailure(
  result: Result<PlainObject>,
  code: string,
  message: string,
): asserts result is Extract<Result<PlainObject>, { status: "failure" }> {
  expect(result.status).toBe("failure");
  if (result.status !== "failure") {
    throw new Error("Expected workflow to fail.");
  }

  expect(result.failure).toMatchObject({
    code,
    message: expect.stringContaining(message),
  });
}

async function expectPersistedEventTypes(runDir: string, expectedTypes: readonly Event["type"][]) {
  const eventsJsonl = await readFile(join(runDir, "events.jsonl"), "utf8");
  const persistedEvents = eventsJsonl
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line) as Event);

  expect(
    persistedEvents
      .filter((event) => event.type !== "branch.created" && event.type !== "branch.statusChanged")
      .map((event) => event.type),
  ).toEqual(expectedTypes);
}
