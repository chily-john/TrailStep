import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";
import {
  type ContinuationResult,
  done,
  jsonSchema,
  step,
  subPrompt,
  type Workflow,
} from "../../../../api/authoring.js";
import type { RunContextEvent } from "../../../../contracts/run-context/run-context.types.js";
import { type AgentAdapter, runWorkflow, trailstepScratchInstruction } from "../../../../index.js";
import { findCompletedSubPromptEvent } from "./sub-prompt-replay.js";

const subPromptShape = jsonSchema<{ answer: string }>({
  type: "object",
  properties: { answer: { type: "string" } },
  required: ["answer"],
  additionalProperties: false,
});

const workflowOutputShape = jsonSchema<{ final: string }>({
  type: "object",
  properties: { final: { type: "string" } },
  required: ["final"],
  additionalProperties: false,
});

describe("subPrompt resume replay", () => {
  it("dispatches separately for each looped invocation of the same step id", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-sub-prompt-loop-"));
    let adapterCalls = 0;
    let turn = 0;

    const adapter: AgentAdapter<{ topic: string }, { answer: string }> = async (request) => {
      if (request.messages.length === 1) {
        return;
      }
      adapterCalls += 1;
      await request.tools
        .find((tool) => tool.name === "submit_output")
        ?.call({ answer: `call-${adapterCalls}` });
    };

    const repeat = step({ id: "repeat" }).do(
      async (input: { topic: string }): Promise<ContinuationResult> => {
        const ask = subPrompt<{ topic: string }, { answer: string }>(
          ({ input: subInput }) => `Choose ${subInput.topic}`,
          {
            output: subPromptShape,
            adapter,
            agent: "helper",
          },
        );
        const answer = await ask(input);
        turn += 1;
        if (turn === 1) {
          return repeat(input);
        }
        return done({ final: answer.answer });
      },
    );

    const workflow: Workflow<{ topic: string }, { final: string }> = {
      id: "sub-prompt-loop-workflow",
      inputShape: { topic: "string" },
      outputShape: workflowOutputShape,
      agents: { helper: { size: "small" } },
      start(input) {
        return repeat(input);
      },
    };

    const result = await runWorkflow({
      workflow,
      input: { topic: "same" },
      runName: "sub-prompt-loop",
      cwd,
    });

    expect(result.status).toBe("success");
    if (result.status !== "success") {
      throw new Error(result.failure.message);
    }
    expect(result.output).toEqual({ final: "call-2" });
    expect(adapterCalls).toBe(2);
    const started = result.events.filter((event) => event.type === "subPrompt.started");
    const completed = result.events.filter((event) => event.type === "subPrompt.completed");
    expect(started).toHaveLength(2);
    expect(completed).toHaveLength(2);
    const startedPaths = started.map(
      (event) => event.payload.artifactPaths as { readonly outputFile: string },
    );
    expect(startedPaths.map((paths) => paths.outputFile)).toEqual([
      expect.stringMatching(/^steps\/0001-repeat\/subPrompts\/0001-[^/]+\/output\.json$/),
      expect.stringMatching(/^steps\/0002-repeat\/subPrompts\/0001-[^/]+\/output\.json$/),
    ]);
    for (const paths of startedPaths) {
      expect(
        JSON.parse(await readFile(join(result.runDir, paths.outputFile), "utf8")),
      ).toBeDefined();
    }
  });

  it("replays each looped invocation from its own recorded step identity", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-sub-prompt-loop-replay-"));
    let adapterCalls = 0;
    let failFinish = true;

    const adapter: AgentAdapter<{ topic: string }, { answer: string }> = async (request) => {
      if (request.messages.length === 1) {
        return;
      }
      adapterCalls += 1;
      await request.tools
        .find((tool) => tool.name === "submit_output")
        ?.call({ answer: `call-${adapterCalls}` });
    };

    const finish = step({ id: "finish" }).do((input: { readonly answer: string }) => {
      if (failFinish) {
        throw new Error("finish unavailable");
      }
      return done({ final: input.answer });
    });
    const repeat = step({ id: "repeat" }).do(
      async (input: { topic: string }): Promise<ContinuationResult> => {
        const ask = subPrompt<{ topic: string }, { answer: string }>(
          ({ input: subInput }) => `Choose ${subInput.topic}`,
          {
            output: subPromptShape,
            adapter,
            agent: "helper",
          },
        );
        const answer = await ask(input);
        if (answer.answer === "call-1") {
          return repeat(input);
        }
        return finish({ answer: answer.answer });
      },
    );

    const workflow: Workflow<{ topic: string }, { final: string }> = {
      id: "sub-prompt-loop-replay-workflow",
      inputShape: { topic: "string" },
      outputShape: workflowOutputShape,
      agents: { helper: { size: "small" } },
      start(input) {
        return repeat(input);
      },
    };

    const failed = await runWorkflow({
      workflow,
      input: { topic: "same" },
      runName: "sub-prompt-loop-replay",
      cwd,
    });
    expect(failed.status).toBe("failure");
    expect(adapterCalls).toBe(2);

    failFinish = false;
    const resumed = await runWorkflow({
      workflow,
      resume: { runDir: failed.runDir },
    });
    expect(resumed.status).toBe("success");
    if (resumed.status !== "success") {
      throw new Error(resumed.failure.message);
    }
    expect(resumed.output).toEqual({ final: "call-2" });
    expect(adapterCalls).toBe(2);
  });

  it("dispatches separately for parallel sibling invocations with the same step id and prompt", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-sub-prompt-siblings-"));
    let adapterCalls = 0;

    const adapter: AgentAdapter<{ topic: string }, { answer: string }> = async (request) => {
      if (request.messages.length === 1) {
        return;
      }
      adapterCalls += 1;
      await request.tools
        .find((tool) => tool.name === "submit_output")
        ?.call({ answer: `call-${adapterCalls}` });
    };

    const sibling = step({ id: "sibling" }).do(async (input: { topic: string }) => {
      const ask = subPrompt<{ topic: string }, { answer: string }>(
        ({ input: subInput }) => `Choose ${subInput.topic}`,
        {
          output: subPromptShape,
          adapter,
          agent: "helper",
        },
      );
      const answer = await ask(input);
      return done({ answer: answer.answer });
    });

    const workflow: Workflow<{ topic: string }, Record<string, unknown>> = {
      id: "sub-prompt-sibling-workflow",
      inputShape: { topic: "string" },
      agents: { helper: { size: "small" } },
      start(input) {
        return [sibling(input), sibling(input)];
      },
    };

    const result = await runWorkflow({
      workflow,
      input: { topic: "same" },
      runName: "sub-prompt-siblings",
      cwd,
      scheduler: { workers: 1 },
    });

    expect(result.status).toBe("success");
    if (result.status !== "success") {
      throw new Error(result.failure.message);
    }
    expect(adapterCalls).toBe(2);
    const completed = result.events.filter((event) => event.type === "subPrompt.completed");
    expect(completed).toHaveLength(2);
    expect(
      completed
        .map((event) => (event.payload.output as { readonly answer?: string }).answer)
        .sort(),
    ).toEqual(["call-1", "call-2"]);
    const started = result.events.filter((event) => event.type === "subPrompt.started");
    expect(started).toHaveLength(2);
    const outputFiles = started.map(
      (event) => (event.payload.artifactPaths as { readonly outputFile: string }).outputFile,
    );
    expect(outputFiles).toEqual([
      expect.stringMatching(/^steps\/0001-sibling\/subPrompts\/0001-[^/]+\/output\.json$/),
      expect.stringMatching(/^steps\/0002-sibling\/subPrompts\/0001-[^/]+\/output\.json$/),
    ]);
    for (const outputFile of outputFiles) {
      expect(JSON.parse(await readFile(join(result.runDir, outputFile), "utf8"))).toBeDefined();
    }
  });

  it("reuses completed subPrompt output from events while replaying a completed step", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-sub-prompt-replay-"));
    let adapterInvocations = 0;
    let shouldFailSecondStep = true;

    const adapter: AgentAdapter<{ topic: string }, { answer: string }> = async (request) => {
      adapterInvocations += 1;
      // Round 1: work prompt
      // Round 2: output prompt
      if (request.messages.length === 1) {
        return;
      }
      await request.tools
        .find((tool) => tool.name === "submit_output")
        ?.call({
          answer: `chosen-${request.input.topic}`,
        });
    };

    const workflow = createSubPromptResumeWorkflow({
      adapter,
      shouldFailSecondStep: () => shouldFailSecondStep,
      renderPrompt: ({ topic }) => `Choose ${topic}`,
    });

    const failed = await runWorkflow({
      workflow,
      input: { topic: "alpha" },
      runName: "sub-prompt-replay",
      cwd,
    });

    expect(failed.status).toBe("failure");
    expect(adapterInvocations).toBe(2);
    expect(failed.events.filter((event) => event.type === "subPrompt.completed")).toHaveLength(1);

    const completed = failed.events.find((event) => event.type === "subPrompt.completed");
    const artifactPaths = completed?.payload.artifactPaths as
      | { readonly outputFile?: unknown }
      | undefined;
    const outputFile = artifactPaths?.outputFile;
    if (typeof outputFile !== "string") {
      throw new Error("Expected completed subPrompt event to include an output artifact path.");
    }
    await rm(join(failed.runDir, outputFile));

    shouldFailSecondStep = false;
    const resumed = await runWorkflow({ workflow, resume: { runDir: failed.runDir } });

    expect(resumed.status).toBe("success");
    if (resumed.status !== "success") {
      throw new Error(resumed.failure.message);
    }

    expect(resumed.output).toEqual({ final: "chosen-alpha" });
    expect(adapterInvocations).toBe(2);
    expect(resumed.events.filter((event) => event.type === "subPrompt.started")).toHaveLength(1);
    expect(resumed.events.filter((event) => event.type === "subPrompt.completed")).toHaveLength(1);
  });

  it("redispatches when a completed subPrompt ordinal has a fingerprint mismatch", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-sub-prompt-replay-"));
    let adapterInvocations = 0;
    let shouldFailSecondStep = true;
    let promptVersion = "first";

    const adapter: AgentAdapter<{ topic: string }, { answer: string }> = async (request) => {
      adapterInvocations += 1;
      // Round 1: work prompt
      // Round 2: output prompt
      if (request.messages.length === 1) {
        return;
      }
      await request.tools
        .find((tool) => tool.name === "submit_output")
        ?.call({
          answer: `${request.messages[0]?.content}:${adapterInvocations}`,
        });
    };

    const workflow = createSubPromptResumeWorkflow({
      adapter,
      shouldFailSecondStep: () => shouldFailSecondStep,
      renderPrompt: ({ topic }) => `Choose ${topic} ${promptVersion}`,
    });

    const failed = await runWorkflow({
      workflow,
      input: { topic: "alpha" },
      runName: "sub-prompt-fingerprint-mismatch",
      cwd,
    });

    expect(failed.status).toBe("failure");
    expect(adapterInvocations).toBe(2);

    promptVersion = "second";
    shouldFailSecondStep = false;
    const resumed = await runWorkflow({ workflow, resume: { runDir: failed.runDir } });

    expect(resumed.status).toBe("success");
    if (resumed.status !== "success") {
      throw new Error(resumed.failure.message);
    }

    expect(adapterInvocations).toBe(4);
    const scratch = trailstepScratchInstruction(
      join(cwd, ".trailstep", "tmp", "sub-prompt-fingerprint-mismatch"),
    );
    expect(resumed.output).toEqual({ final: `${scratch}\n\nChoose alpha second:4` });
    expect(resumed.events.filter((event) => event.type === "subPrompt.started")).toHaveLength(2);
    expect(resumed.events.filter((event) => event.type === "subPrompt.completed")).toHaveLength(2);
  });
});

function createSubPromptResumeWorkflow(options: {
  readonly adapter: AgentAdapter<{ topic: string }, { answer: string }>;
  readonly shouldFailSecondStep: () => boolean;
  readonly renderPrompt: (input: { topic: string }) => string;
}): Workflow<{ topic: string }, { final: string }> {
  const secondStep = step({ id: "second" }).do(({ answer }: { answer: string }) => {
    if (options.shouldFailSecondStep()) {
      throw new Error("second step unavailable");
    }

    return done({ final: answer });
  });

  const firstStep = step({ id: "first" }).do(async (input: { topic: string }) => {
    const ask = subPrompt<{ topic: string }, { answer: string }>(
      ({ input }) => options.renderPrompt(input),
      {
        output: subPromptShape,
        adapter: options.adapter,
        agent: "helper",
      },
    );
    const output = await ask(input);
    return secondStep(output);
  });

  return {
    id: "sub-prompt-replay-workflow",
    inputShape: { topic: "string" },
    outputShape: workflowOutputShape,
    agents: { helper: { size: "small" } },
    start(input) {
      return firstStep(input);
    },
  };
}

function completedSubPromptEvent(payload: Record<string, unknown>): RunContextEvent {
  return {
    id: "event-1",
    runId: "run-1",
    workflowId: "workflow-1",
    stepId: "repeat",
    timestamp: "2026-12-18T00:00:00.000Z",
    schemaVersion: "v0",
    type: "subPrompt.completed",
    payload,
  } as RunContextEvent;
}

describe("findCompletedSubPromptEvent identity matching", () => {
  const base = {
    parentStepId: "repeat",
    ordinal: 1,
    fingerprint: "fp-1",
    output: { answer: "cached" },
  };

  it("scopes matches to the invocation identity carried on event provenance", () => {
    const event = completedSubPromptEvent({
      ...base,
      provenance: {
        schemaVersion: 1,
        branchId: "root",
        stepIndex: 2,
        stepArtifactId: "0002-repeat",
        stepAttempt: 1,
      },
    });

    expect(
      findCompletedSubPromptEvent([event], {
        parentStepId: "repeat",
        ordinal: 1,
        fingerprint: "fp-1",
        invocationIdentity: {
          branchId: "root",
          stepIndex: 2,
          stepArtifactId: "0002-repeat",
          stepAttempt: 1,
        },
      }),
    ).toBe(event);
    expect(
      findCompletedSubPromptEvent([event], {
        parentStepId: "repeat",
        ordinal: 1,
        fingerprint: "fp-1",
        invocationIdentity: {
          branchId: "root",
          stepIndex: 3,
          stepArtifactId: "0003-repeat",
          stepAttempt: 1,
        },
      }),
    ).toBeUndefined();
    expect(
      findCompletedSubPromptEvent([event], {
        parentStepId: "repeat",
        ordinal: 1,
        fingerprint: "fp-1",
        invocationIdentity: {
          branchId: "root",
          stepIndex: 2,
          stepArtifactId: "0002-repeat",
          stepAttempt: 2,
        },
      }),
    ).toBeUndefined();
    expect(
      findCompletedSubPromptEvent([event], {
        parentStepId: "repeat",
        ordinal: 1,
        fingerprint: "fp-1",
        invocationIdentity: { stepIndex: 2, stepArtifactId: "0002-repeat" },
      }),
    ).toBe(event);
  });

  it("preserves legacy no-provenance matching only for legacy/replay lookups", () => {
    const legacyEvent = completedSubPromptEvent(base);

    expect(
      findCompletedSubPromptEvent([legacyEvent], {
        parentStepId: "repeat",
        ordinal: 1,
        fingerprint: "fp-1",
      }),
    ).toBe(legacyEvent);
    expect(
      findCompletedSubPromptEvent([legacyEvent], {
        parentStepId: "repeat",
        ordinal: 1,
        fingerprint: "fp-1",
        invocationIdentity: { stepIndex: 2, stepArtifactId: "0002-repeat" },
        allowLegacyEventMatching: true,
      }),
    ).toBe(legacyEvent);
    expect(
      findCompletedSubPromptEvent([legacyEvent], {
        parentStepId: "repeat",
        ordinal: 1,
        fingerprint: "fp-1",
        invocationIdentity: { stepIndex: 2, stepArtifactId: "0002-repeat" },
      }),
    ).toBeUndefined();
  });
});
