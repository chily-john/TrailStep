import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { Event } from "../../../../contracts/events/events.types.js";
import type { RunRuntimeOptions } from "../../../../contracts/run-context/run-context.types.js";
import type { PlainObject } from "../../../../json/json.js";
import { done, jsonSchema, parallel, step } from "../../../authoring/authoring.js";
import { createEvent } from "../../../run-store/events/events.js";
import { emptyRunState } from "../../../run-store/run-state/run-state.js";
import {
  forwardRuntimeOptions,
  runContinuation as runContinuationImpl,
} from "./run-continuation.js";
import type { RunContinuationOptions, RunContinuationResult } from "./step/step.js";
import { handleResumedWaitPhase, type ResumedWaitDetails } from "./wait/wait.js";

type TestContinuationOptions = Omit<RunContinuationOptions, keyof RunRuntimeOptions> &
  Partial<RunRuntimeOptions>;

/**
 * Test-only defaulting wrapper for the direct continuation unit tests: the
 * production options require every carrier field, so each test names only the
 * fields it exercises and the wrapper fills the rest with the same defaults
 * runWorkflow maps at the public boundary.
 */
async function runContinuation(options: TestContinuationOptions): Promise<RunContinuationResult> {
  const runtime: RunRuntimeOptions = {
    runId: options.runId ?? "test-run",
    emit: options.emit ?? (async () => undefined),
    getRunState: options.getRunState ?? undefined,
    maxSteps: options.maxSteps ?? 1000,
    workflowAgents: options.workflowAgents ?? {},
    workflowTimeout: options.workflowTimeout ?? undefined,
    workflowRetry: options.workflowRetry ?? undefined,
    runDir: options.runDir ?? ".",
    tmpDir: options.tmpDir ?? join(options.runDir ?? ".", "tmp", options.runId ?? "test-run"),
    projectCwd: options.projectCwd ?? options.cwd ?? process.cwd(),
    cwd: options.cwd ?? process.cwd(),
    trailstepConfig: options.trailstepConfig ?? undefined,
    env: options.env ?? undefined,
    workingAgentProcessRunner: options.workingAgentProcessRunner ?? undefined,
    providerWorkingRunner: options.providerWorkingRunner ?? undefined,
    providerStderrMode: options.providerStderrMode ?? "mirror",
    processRunner: options.processRunner ?? undefined,
    interactiveAttached: options.interactiveAttached ?? undefined,
  };
  return await runContinuationImpl({ ...options, ...runtime });
}

describe("runContinuation", () => {
  it("runs an existing prompted step through prompt and do phases without changing events or values", async () => {
    const events: Event[] = [];
    const output = jsonSchema<{ readonly answer: string } & Record<string, unknown>>({
      type: "object",
      properties: { answer: { type: "string" } },
      required: ["answer"],
      additionalProperties: false,
    });
    const doCalls: Array<{
      readonly output: { readonly answer: string } & Record<string, unknown>;
      readonly input: { readonly question: string } & Record<string, unknown>;
    }> = [];

    const node = step({ id: "answer" })
      .prompt<
        { readonly question: string } & Record<string, unknown>,
        { readonly answer: string } & Record<string, unknown>
      >(({ input }) => `Answer ${input.question}.`, {
        output,
        adapter: async ({ messages, tools }) => {
          // Round 1: work prompt - just acknowledge
          // Round 2: output prompt - submit output
          if (messages.length === 1) {
            return; // Work round, no output yet
          }
          expect(messages[0]?.content).toBe("Answer phase refactor?.");
          await tools[0]?.call({ answer: "yes" });
        },
      })
      .do((agentOutput, stepInput) => {
        doCalls.push({ output: agentOutput, input: stepInput });
        return done({ summary: `${stepInput.question} ${agentOutput.answer}` });
      })({ question: "phase refactor?" });

    expect(node.phases?.map((phase) => phase.kind)).toEqual(["prompt", "do"]);

    const result = await runContinuation({
      node,
      runId: "prompted-phase-regression-run",
      workflowId: "prompted-phase-regression-workflow",
      emit: async (event) => {
        events.push(event);
      },
      maxSteps: 1000,
      initialSource: "test",
      workflowAgents: {},
      runDir: ".",
      cwd: process.cwd(),
    });

    expect(result).toEqual({
      status: "success",
      output: { summary: "phase refactor? yes" },
    });
    expect(doCalls).toEqual([
      { output: { answer: "yes" }, input: { question: "phase refactor?" } },
    ]);
    expect(events.map((event) => event.type)).toEqual([
      "step.started",
      "agent.toolCall",
      "step.completed",
    ]);
    expect(events[0]).toMatchObject({ payload: { kind: "agent" } });
    expect(events[2]).toMatchObject({ payload: { output: { answer: "yes" } } });
  });

  it("runs an existing code step as a do phase without changing completion events", async () => {
    const events: Event[] = [];
    const node = step({ id: "prepare" }).do(
      (input: { readonly value: number } & Record<string, unknown>, secondArg) => {
        expect(secondArg).toEqual(input);
        return done({ value: input.value + 1 });
      },
    )({ value: 41 });

    expect(node.phases?.map((phase) => phase.kind)).toEqual(["do"]);

    const result = await runContinuation({
      node,
      runId: "code-phase-regression-run",
      workflowId: "code-phase-regression-workflow",
      emit: async (event) => {
        events.push(event);
      },
      maxSteps: 1000,
      initialSource: "test",
      workflowAgents: {},
      runDir: ".",
      cwd: process.cwd(),
    });

    expect(result).toEqual({ status: "success", output: { value: 42 } });
    expect(events.map((event) => event.type)).toEqual(["step.started", "step.completed"]);
    expect(events[0]).toMatchObject({ payload: { kind: "code" } });
    expect(events[1]).toMatchObject({ payload: {} });
  });

  it("includes optional step title and description in step.started payload", async () => {
    const events: Event[] = [];
    const node = step({
      id: "delegate-turn",
      title: "Delegate turn",
      description: "Runs one continued delegate-agent turn.",
    })
      .prompt("Delegate the turn.", {
        output: jsonSchema<{ readonly summary: string } & Record<string, unknown>>({
          type: "object",
          properties: { summary: { type: "string" } },
          required: ["summary"],
          additionalProperties: false,
        }),
        adapter: async ({ tools }) => {
          await tools[0]?.call({ summary: "done" });
        },
      })
      .do(() => done({ ok: true }))({});

    const result = await runContinuation({
      node,
      runId: "step-metadata-run",
      workflowId: "step-metadata-workflow",
      emit: async (event) => {
        events.push(event);
      },
      maxSteps: 1000,
      initialSource: "test",
      workflowAgents: {},
      runDir: ".",
      cwd: process.cwd(),
    });

    expect(result.status).toBe("success");
    expect(events[0]).toMatchObject({
      stepId: "delegate-turn",
      payload: {
        stepName: "delegate-turn",
        title: "Delegate turn",
        description: "Runs one continued delegate-agent turn.",
        kind: "agent",
      },
    });
  });

  it("emits ordered display phases before prompt, after prompt, and after do", async () => {
    const events: Event[] = [];
    const trace: string[] = [];
    const output = jsonSchema<
      { readonly summary: string; readonly changedFiles: readonly string[] } & Record<
        string,
        unknown
      >
    >({
      type: "object",
      properties: {
        summary: { type: "string" },
        changedFiles: { type: "array", items: { type: "string" } },
      },
      required: ["summary", "changedFiles"],
      additionalProperties: false,
    });

    const node = step({ id: "delegate-turn" })
      .display(async ({ input }) => {
        trace.push("display:before");
        return `Delegating: ${input.task}`;
      })
      .display("After first display")
      .prompt<
        { readonly task: string } & Record<string, unknown>,
        { readonly summary: string; readonly changedFiles: readonly string[] } & Record<
          string,
          unknown
        >
      >(({ input }) => `Handle ${input.task}.`, {
        output,
        adapter: async ({ messages, tools }) => {
          // Round 1: work prompt
          // Round 2: output prompt
          if (messages.length === 1) {
            trace.push("prompt");
            expect(messages[0]?.content).toBe("Handle ordered display.");
            return;
          }
          await tools[0]?.call({ summary: "Delegate summarized", changedFiles: ["a.ts"] });
        },
      })
      .display(({ output }) => {
        trace.push(`display:after-prompt:${output.summary}`);
        return {
          message: output.summary,
          data: { changedFiles: output.changedFiles },
        };
      })
      .do((agentOutput, stepInput) => {
        trace.push("do");
        return done({ summary: `${stepInput.task}: ${agentOutput.summary}` });
      })
      .display({ message: "Delegate turn finished", level: "warning" })({
      task: "ordered display",
    });

    expect(node.phases?.map((phase) => phase.kind)).toEqual([
      "display",
      "display",
      "prompt",
      "display",
      "do",
      "display",
    ]);

    const result = await runContinuation({
      node,
      runId: "display-phase-run",
      workflowId: "display-phase-workflow",
      emit: async (event) => {
        events.push(event);
      },
      maxSteps: 1000,
      initialSource: "test",
      workflowAgents: {},
      runDir: ".",
      cwd: process.cwd(),
    });

    expect(result).toEqual({
      status: "success",
      output: { summary: "ordered display: Delegate summarized" },
    });
    expect(trace).toEqual([
      "display:before",
      "prompt",
      "display:after-prompt:Delegate summarized",
      "do",
    ]);
    expect(events.map((event) => event.type)).toEqual([
      "step.started",
      "step.display",
      "step.display",
      "agent.toolCall",
      "step.completed",
      "step.display",
      "step.display",
    ]);
    expect(events.filter((event) => event.type === "step.display")).toEqual([
      expect.objectContaining({
        payload: { message: "Delegating: ordered display", level: "info", phaseIndex: 0 },
      }),
      expect.objectContaining({
        payload: { message: "After first display", level: "info", phaseIndex: 1 },
      }),
      expect.objectContaining({
        payload: {
          message: "Delegate summarized",
          level: "info",
          data: { changedFiles: ["a.ts"] },
          phaseIndex: 3,
        },
      }),
      expect.objectContaining({
        payload: { message: "Delegate turn finished", level: "warning", phaseIndex: 5 },
      }),
    ]);
  });

  it("fails clearly when a display callback returns an invalid value", async () => {
    const events: Event[] = [];
    const node = step({ id: "bad-display" })
      .display(() => 123 as never)
      .do(() => done({ ok: true }))({});

    const result = await runContinuation({
      node,
      runId: "bad-display-run",
      workflowId: "bad-display-workflow",
      emit: async (event) => {
        events.push(event);
      },
      maxSteps: 1000,
      initialSource: "test",
      workflowAgents: {},
      runDir: ".",
      cwd: process.cwd(),
    });

    expect(result.status).toBe("failure");
    if (result.status !== "failure") {
      throw new Error("Expected runContinuation to fail.");
    }
    expect(result.failure.message).toContain(
      "step bad-display display phase 0 must resolve to a string or an object with a string message",
    );
    expect(events.map((event) => event.type)).toEqual(["step.started", "step.failed"]);
  });

  it("makes multiple satisfied wait outputs addressable by id in do", async () => {
    const runDir = await mkdtemp(join(tmpdir(), "trailstep-core-multiple-waits-"));
    const approvalDir = join(runDir, "steps", "0001-review", "waits", "approval");
    const ticketDir = join(runDir, "steps", "0001-review", "waits", "ticket");
    await mkdir(approvalDir, { recursive: true });
    await mkdir(ticketDir, { recursive: true });
    await writeFile(join(approvalDir, "answer.json"), JSON.stringify({ approved: true }), "utf8");
    await writeFile(join(ticketDir, "answer.json"), JSON.stringify({ ticket: "OPS-1" }), "utf8");
    const events: Event[] = [];
    const node = step({ id: "review" })
      .wait({
        id: "approval",
        kind: "input",
        message: "Approve?",
        output: { approved: "boolean" },
      })
      .wait({
        id: "ticket",
        kind: "input",
        message: "Ticket?",
        output: { ticket: "string" },
      })
      .do(({ waits }) =>
        done({ approved: waits.approval?.approved, ticket: waits.ticket?.ticket }),
      )({});

    const result = await runContinuation({
      node,
      runId: "multiple-waits-run",
      workflowId: "multiple-waits-workflow",
      emit: async (event) => {
        events.push(event);
      },
      maxSteps: 1000,
      initialSource: "test",
      workflowAgents: {},
      runDir,
      cwd: process.cwd(),
    });

    expect(result).toEqual({ status: "success", output: { approved: true, ticket: "OPS-1" } });
    expect(events.map((event) => event.type)).toEqual([
      "step.started",
      "wait.satisfied",
      "wait.satisfied",
      "step.completed",
    ]);
  });

  it("fails clearly when a step reaches duplicate wait ids", async () => {
    const runDir = await mkdtemp(join(tmpdir(), "trailstep-core-duplicate-wait-"));
    const answerDir = join(runDir, "steps", "0001-review", "waits", "approval");
    await mkdir(answerDir, { recursive: true });
    await writeFile(join(answerDir, "answer.json"), JSON.stringify({ approved: true }), "utf8");
    const node = step({ id: "review" })
      .wait({
        id: "approval",
        kind: "input",
        message: "First approval?",
        output: { approved: "boolean" },
      })
      .wait({
        id: "approval",
        kind: "input",
        message: "Second approval?",
        output: { approved: "boolean" },
      })
      .do(() => done({ ok: true }))({});

    const result = await runContinuation({
      node,
      runId: "duplicate-wait-run",
      workflowId: "duplicate-wait-workflow",
      emit: async () => {},
      maxSteps: 1000,
      initialSource: "test",
      workflowAgents: {},
      runDir,
      cwd: process.cwd(),
    });

    expect(result.status).toBe("failure");
    if (result.status !== "failure") {
      throw new Error("Expected runContinuation to fail.");
    }
    expect(result.failure.message).toContain("duplicate wait id 'approval'");
  });

  it("fails clearly when a wait is missing an output shape", async () => {
    const result = await runContinuation({
      node: step({ id: "approval" })
        .wait({ id: "approval", kind: "input", message: "Approve?" } as never)
        .do(() => done({ ok: true }))({}),
      runId: "missing-wait-output-run",
      workflowId: "missing-wait-output-workflow",
      emit: async () => {},
      maxSteps: 1000,
      initialSource: "test",
      workflowAgents: {},
      runDir: await mkdtemp(join(tmpdir(), "trailstep-core-missing-wait-output-")),
      cwd: process.cwd(),
    });

    expect(result.status).toBe("failure");
    if (result.status !== "failure") {
      throw new Error("Expected runContinuation to fail.");
    }
    expect(result.failure.message).toContain("requires an output shape");
  });

  it("still requires an output shape for working prompted steps", async () => {
    const result = await runContinuation({
      node: step({ id: "draft" }).prompt("Draft the plan.", { agent: "writer" }).do(done)({}),
      runId: "working-missing-output-shape-run",
      workflowId: "working-missing-output-shape-workflow",
      emit: async () => {},
      maxSteps: 1000,
      initialSource: "test",
      workflowAgents: { writer: { size: "small" } },
      runDir: ".",
      cwd: process.cwd(),
      trailstepConfig: {
        version: 1,
        customProviders: {},
        agents: {},
      },
    });

    expect(result.status).toBe("failure");
    if (result.status !== "failure") {
      throw new Error("Expected runContinuation to fail.");
    }
    expect(result.failure.message).toContain("requires an output shape");
  });

  it("routes a thrown step error through an error continuation to done", async () => {
    const events: Event[] = [];
    const runId = "recover-thrown-step-error-run";
    const workflowId = "recover-thrown-step-error-workflow";

    events.push(
      createEvent({
        runId,
        workflowId,
        type: "workflow.started",
        payload: { input: { value: 1 } },
      }),
    );

    const firstNode = step({
      id: "explode",
    })
      .do(() => {
        throw new Error("Boom");
      })
      .catch((error) => done({ status: "failed", summary: error.message }))({ value: 1 });

    const result = await runContinuation({
      node: firstNode,
      runId,
      workflowId,
      emit: async (event) => {
        events.push(event);
      },
      maxSteps: 1000,
      initialSource: `workflow.start for workflow ${workflowId}`,
      workflowAgents: {},
      runDir: ".",
      cwd: process.cwd(),
    });

    expect(result).toEqual({
      status: "success",
      output: { status: "failed", summary: "Boom" },
    });

    if (result.status === "success") {
      events.push(
        createEvent({
          runId,
          workflowId,
          type: "workflow.completed",
          payload: { output: result.output },
        }),
      );
    }

    expect(events.map((event) => event.type)).toEqual([
      "workflow.started",
      "step.started",
      "step.failed",
      "workflow.completed",
    ]);
    expect(events[3]).toMatchObject({
      payload: { output: { status: "failed", summary: "Boom" } },
    });
  });

  it("emits canonical D1 fields for resumed waiting, satisfied, and failed waits", async () => {
    const runDir = await mkdtemp(join(tmpdir(), "trailstep-core-resumed-wait-canonical-"));
    const wait: ResumedWaitDetails = {
      stepId: "review",
      waitId: "approval",
      kind: "input",
      message: "Approve?",
      phaseIndex: 2,
      retryAfterSeconds: 30,
      artifactPaths: {
        requestFile: "steps/0001-review/waits/approval/request.json",
        answerFile: "steps/0001-review/waits/approval/answer.json",
      },
      outputSchema: {
        type: "object",
        properties: { approved: { type: "boolean" } },
        required: ["approved"],
        additionalProperties: false,
      },
    };
    const events: Event[] = [];
    const emit = async (event: Event): Promise<void> => {
      events.push(event);
    };
    const options = {
      wait,
      stepId: "review",
      runDir,
      runId: "resumed-wait-run",
      workflowId: "resumed-wait-workflow",
      emit,
    };

    const waiting = await handleResumedWaitPhase(options);
    expect(waiting).toEqual({
      status: "waiting",
      wait: {
        stepId: "review",
        waitId: "approval",
        kind: "input",
        message: "Approve?",
        retryAfterSeconds: 30,
        artifactPaths: wait.artifactPaths,
      },
    });
    expect(events).toEqual([]);

    const answerPath = join(runDir, "steps", "0001-review", "waits", "approval", "answer.json");
    await mkdir(join(runDir, "steps", "0001-review", "waits", "approval"), { recursive: true });
    await writeFile(answerPath, JSON.stringify({ approved: true }), "utf8");

    const satisfied = await handleResumedWaitPhase(options);
    expect(satisfied).toEqual({
      status: "satisfied",
      waitId: "approval",
      output: { approved: true },
    });
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      stepId: "review",
      type: "wait.satisfied",
      payload: {
        waitId: "approval",
        kind: "input",
        message: "Approve?",
        phaseIndex: 2,
        retryAfterSeconds: 30,
        artifactPaths: wait.artifactPaths,
        output: { approved: true },
      },
    });

    events.length = 0;
    await writeFile(answerPath, JSON.stringify({ approved: "yes" }), "utf8");
    await expect(handleResumedWaitPhase(options)).rejects.toThrow(/failed schema validation/u);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      stepId: "review",
      type: "wait.failed",
      payload: {
        waitId: "approval",
        kind: "input",
        message: "Approve?",
        phaseIndex: 2,
        artifactPaths: wait.artifactPaths,
        failure: { code: "validation_failed" },
      },
    });
  });

  it("shapes parallel split options and post continuations identically across step and error-continuation boundaries", async () => {
    const child = step({ id: "boundary-child" }).do((input: Record<string, never>) => done(input));
    const nodePost = () => done({ post: true });
    const makeParallel = () =>
      parallel([child({}), child({})], { failurePolicy: "all-settled", concurrency: 1 }).post(
        nodePost,
      );

    const fromStep = step({ id: "parallel-returning-step" }).do(() => makeParallel())({});
    const stepResult = await runContinuation({
      node: fromStep,
      runId: "boundary-step-run",
      workflowId: "boundary-step-workflow",
      emit: async () => {},
      maxSteps: 1000,
      initialSource: "boundary step source",
      workflowAgents: {},
      runDir: await mkdtemp(join(tmpdir(), "trailstep-core-boundary-step-")),
      cwd: process.cwd(),
      returnContinuationArrays: true,
    });
    expect(stepResult).toMatchObject({
      status: "split",
      source: "step parallel-returning-step",
      parallelOptions: { failurePolicy: "all-settled", concurrency: 1 },
      postContinuation: nodePost,
    });

    const fromError = step({ id: "parallel-error-step" })
      .do(() => {
        throw new Error("continue via error");
      })
      .catch(() => makeParallel())({});
    const errorResult = await runContinuation({
      node: fromError,
      runId: "boundary-error-run",
      workflowId: "boundary-error-workflow",
      emit: async () => {},
      maxSteps: 1000,
      initialSource: "boundary error source",
      workflowAgents: {},
      runDir: await mkdtemp(join(tmpdir(), "trailstep-core-boundary-error-")),
      cwd: process.cwd(),
      returnContinuationArrays: true,
    });
    expect(errorResult).toMatchObject({
      status: "split",
      source: "error continuation for step parallel-error-step",
      parallelOptions: { failurePolicy: "all-settled", concurrency: 1 },
      postContinuation: nodePost,
    });
  });

  it("initializes invocation frames and workflow context from resume options and pops them on done", async () => {
    const events: Event[] = [];
    const outputSchema = jsonSchema<{ readonly value: number } & Record<string, unknown>>({
      type: "object",
      properties: { value: { type: "number" } },
      required: ["value"],
      additionalProperties: false,
    });
    let postOutput: PlainObject | undefined;
    const innerNode = step({ id: "resumed-inner" }).do((input: PlainObject) =>
      done({ value: Number(input.value) + 1 }),
    )({ value: 4 });
    const result = await runContinuation({
      node: innerNode,
      runId: "initial-frame-run",
      workflowId: "caller-workflow",
      emit: async (event) => {
        events.push(event);
      },
      maxSteps: 1000,
      initialSource: "resume source",
      workflowAgents: {},
      runDir: await mkdtemp(join(tmpdir(), "trailstep-core-initial-frame-")),
      cwd: process.cwd(),
      initialInvocationFrames: [
        {
          workflowId: "caller-workflow",
          workflowAgents: {},
          invocationWorkflowId: "callee-workflow",
          postContinuation: (output) => {
            postOutput = output;
            return done({ posted: output.value });
          },
        },
      ],
      initialWorkflowContext: {
        workflowId: "callee-workflow",
        workflowAgents: { reviewer: { size: "small" } },
        workflowOutputSchema: outputSchema,
      },
    });

    expect(result).toEqual({ status: "success", output: { posted: 5 } });
    expect(postOutput).toEqual({ value: 5 });
    expect(events.find((event) => event.type === "step.started")?.workflowId).toBe(
      "callee-workflow",
    );
  });

  it("carries current workflow context and per-post-stage caller contexts on a split result", async () => {
    const outputSchema = jsonSchema<{ readonly value: number } & Record<string, unknown>>({
      type: "object",
      properties: { value: { type: "number" } },
      required: ["value"],
      additionalProperties: false,
    });
    const child = step({ id: "split-context-child" }).do(() => done({}));
    const node = parallel([child({}), child({})]).post(() => done({ node: true }));
    const result = await runContinuation({
      node,
      runId: "split-context-run",
      workflowId: "caller-workflow",
      emit: async () => undefined,
      maxSteps: 1000,
      initialSource: "split source",
      workflowAgents: {},
      runDir: await mkdtemp(join(tmpdir(), "trailstep-core-split-context-")),
      cwd: process.cwd(),
      returnContinuationArrays: true,
      initialInvocationFrames: [
        {
          workflowId: "caller-workflow",
          workflowAgents: {},
          invocationWorkflowId: "callee-workflow",
          postContinuation: () => done({ caller: true }),
        },
      ],
      initialWorkflowContext: {
        workflowId: "callee-workflow",
        workflowAgents: { reviewer: { size: "small" } },
        workflowOutputSchema: outputSchema,
      },
    });

    expect(result.status).toBe("split");
    if (result.status !== "split") {
      throw new Error("expected split result");
    }
    expect(result.workflowContext).toMatchObject({
      workflowId: "callee-workflow",
      workflowAgents: { reviewer: { size: "small" } },
    });
    expect(result.postStageContexts?.map((context) => context?.workflowId)).toEqual([
      "callee-workflow",
      "caller-workflow",
    ]);
  });

  it("forwards every runtime carrier field with sentinel parity (seeded drop fails)", () => {
    const state = emptyRunState({ runId: "parity-run", workflowId: "parity-workflow" });
    const emit = async (): Promise<void> => undefined;
    const workingAgentProcessRunner = async () => ({ exitCode: 0 });
    const providerWorkingRunner = async () => ({ exitCode: 0, stdout: "" });
    const processRunner = async () => ({ exitCode: 0 });
    const runtime: RunRuntimeOptions = {
      runId: "parity-run",
      emit,
      getRunState: () => state,
      maxSteps: 17,
      workflowAgents: { sentinelRole: { size: "large" } },
      workflowTimeout: 1234,
      workflowRetry: { maxAttempts: 9, retryOn: "always" },
      runDir: "/sentinel/run-dir",
      tmpDir: "/sentinel/tmp-dir",
      projectCwd: "/sentinel/project-cwd",
      cwd: "/sentinel/exec-cwd",
      trailstepConfig: { version: 1, customProviders: {}, agents: {} },
      env: { CARRIER_SENTINEL: "present" },
      workingAgentProcessRunner,
      providerWorkingRunner,
      processRunner,
      interactiveAttached: true,
      providerStderrMode: "capture",
    };

    const forwarded = forwardRuntimeOptions(runtime);

    expect(forwarded).toStrictEqual(runtime);
    expect(forwarded.runId).toBe("parity-run");
    expect(forwarded.maxSteps).toBe(17);
    expect(forwarded.workflowRetry).toEqual({ maxAttempts: 9, retryOn: "always" });
    expect(forwarded.workflowTimeout).toBe(1234);
    expect(forwarded.workflowAgents).toEqual({ sentinelRole: { size: "large" } });
    expect(forwarded.env).toEqual({ CARRIER_SENTINEL: "present" });
    expect(forwarded.workingAgentProcessRunner).toBe(workingAgentProcessRunner);
    expect(forwarded.providerWorkingRunner).toBe(providerWorkingRunner);
    expect(forwarded.processRunner).toBe(processRunner);
    expect(forwarded.interactiveAttached).toBe(true);
    expect(forwarded.providerStderrMode).toBe("capture");
    expect(forwarded.getRunState?.()).toBe(state);
  });
});
