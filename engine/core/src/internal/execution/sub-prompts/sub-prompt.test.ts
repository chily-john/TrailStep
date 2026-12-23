import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";
import { done, jsonSchema, step, subPrompt, type Workflow } from "../../../api/authoring.js";
import {
  type AgentAdapter,
  requestCancellation,
  runWorkflow,
  trailstepScratchInstruction,
} from "../../../index.js";

function withoutBranchStateEvents<T extends { readonly type: string }>(
  events: readonly T[],
): readonly T[] {
  return events.filter(
    (event) => event.type !== "branch.created" && event.type !== "branch.statusChanged",
  );
}

describe("subPrompt", () => {
  it("dispatches an adapter-backed subPrompt inside a code step and returns validated output", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-sub-prompt-"));
    const resultShape = jsonSchema<{ answer: string }>({
      type: "object",
      properties: { answer: { type: "string" } },
      required: ["answer"],
      additionalProperties: false,
    });
    const finalShape = jsonSchema<{ final: string }>({
      type: "object",
      properties: { final: { type: "string" } },
      required: ["final"],
      additionalProperties: false,
    });

    const expectedTmpDir = join(cwd, ".trailstep", "tmp", "sub-prompt-run");
    const adapter: AgentAdapter<{ topic: string }, { answer: string }> = async (request) => {
      expect(request.input).toEqual({ topic: "alpha" });
      expect(request.requirements).toEqual({ size: "small", name: "helper" });
      expect(request.model).toEqual({ adapterKey: "custom", model: "helper" });
      expect(request.step.output).toBe(resultShape);
      const submitOutput = request.tools.find((tool) => tool.name === "submit_output");
      expect(submitOutput).toBeDefined();
      // Round 1: work prompt (messages.length === 1)
      // Round 2: output prompt (messages.length === 2)
      if (request.messages.length === 1) {
        expect(request.messages[0]).toEqual({
          role: "user",
          content: `${trailstepScratchInstruction(expectedTmpDir)}\n\nChoose alpha`,
        });
        return;
      }
      await submitOutput?.call({ answer: "chosen-alpha" });
    };

    const orchestrate = step({ id: "orchestrate" }).do(async (input: { topic: string }) => {
      const ask = subPrompt(({ input }) => `Choose ${input.topic}`, {
        output: resultShape,
        adapter,
        agent: "helper",
      });
      const answer = await ask(input);
      return done({ final: answer.answer });
    });

    const workflow: Workflow<{ topic: string }, { final: string }> = {
      id: "sub-prompt-workflow",
      inputShape: { topic: "string" },
      outputShape: finalShape,
      agents: { helper: { size: "small", name: "helper" } },
      start(input) {
        return orchestrate(input);
      },
    };

    const result = await runWorkflow({
      workflow,
      input: { topic: "alpha" },
      runName: "sub-prompt-run",
      cwd,
    });

    expect(result.status).toBe("success");
    if (result.status !== "success") {
      throw new Error(result.failure.message);
    }

    expect(result.output).toEqual({ final: "chosen-alpha" });
    expect(withoutBranchStateEvents(result.events).map((event) => event.type)).toEqual([
      "workflow.started",
      "step.started",
      "subPrompt.started",
      "agent.toolCall",
      "subPrompt.completed",
      "step.completed",
      "workflow.completed",
    ]);

    const started = result.events.find((event) => event.type === "subPrompt.started");
    expect(started).toMatchObject({
      stepId: "orchestrate",
      payload: {
        parentStepId: "orchestrate",
        ordinal: 1,
        fingerprint: expect.any(String),
        artifactPaths: {
          promptFile: expect.stringMatching(
            /^steps\/0001-orchestrate\/subPrompts\/0001-[^/]+\/prompt\.txt$/,
          ),
          outputFile: expect.stringMatching(
            /^steps\/0001-orchestrate\/subPrompts\/0001-[^/]+\/output\.json$/,
          ),
        },
      },
    });

    const completed = result.events.find((event) => event.type === "subPrompt.completed");
    expect(completed).toMatchObject({
      stepId: "orchestrate",
      payload: {
        parentStepId: "orchestrate",
        ordinal: 1,
        fingerprint: started?.payload.fingerprint,
        output: { answer: "chosen-alpha" },
        artifactPaths: started?.payload.artifactPaths,
      },
    });

    const artifactPaths = started?.payload.artifactPaths as {
      readonly promptFile: string;
      readonly outputFile: string;
    };
    const promptFile = join(result.runDir, artifactPaths.promptFile);
    const outputFile = join(result.runDir, artifactPaths.outputFile);
    await expect(readFile(promptFile, "utf8")).resolves.toContain("Choose alpha");
    await expect(readFile(promptFile, "utf8")).resolves.toContain(
      trailstepScratchInstruction(expectedTmpDir),
    );
    await expect(JSON.parse(await readFile(outputFile, "utf8"))).toEqual({
      answer: "chosen-alpha",
    });
  });

  it("aborts an in-flight adapter-backed subPrompt when the step times out", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-sub-prompt-timeout-"));
    const resultShape = jsonSchema<{ answer: string }>({
      type: "object",
      properties: { answer: { type: "string" } },
      required: ["answer"],
      additionalProperties: false,
    });
    let adapterStarted = false;
    let sawAbortedSignal = false;
    let adapterSettledOnAbort = false;

    const adapter: AgentAdapter<Record<string, never>, { answer: string }> = async (request) => {
      adapterStarted = true;
      expect(request.signal).toBeDefined();
      await new Promise<void>((_, reject) => {
        const signal = request.signal;
        if (signal?.aborted) {
          sawAbortedSignal = true;
          adapterSettledOnAbort = true;
          reject(new Error("adapter_cancelled"));
          return;
        }
        signal?.addEventListener(
          "abort",
          () => {
            sawAbortedSignal = true;
            adapterSettledOnAbort = true;
            reject(new Error("adapter_cancelled"));
          },
          { once: true },
        );
      });
    };

    const slowSubPrompt = step({
      id: "slow-sub-prompt",
      timeout: 100,
      retry: { maxAttempts: 1 },
    }).do(async () => {
      const ask = subPrompt<Record<string, never>, { readonly answer: string }>("Wait for input", {
        output: resultShape,
        adapter,
        agent: "helper",
      });
      const answer = await ask({});
      return done({ final: answer.answer });
    });

    const workflow: Workflow<Record<string, never>, { final: string }> = {
      id: "sub-prompt-timeout-workflow",
      inputShape: {},
      outputShape: { final: "string" },
      agents: { helper: { size: "small" } },
      start() {
        return slowSubPrompt({});
      },
    };

    const result = await runWorkflow({
      workflow,
      input: {},
      runName: "sub-prompt-timeout",
      cwd,
    });

    expect(adapterStarted).toBe(true);
    expect(sawAbortedSignal).toBe(true);
    expect(adapterSettledOnAbort).toBe(true);
    expect(result.status).toBe("failure");
    if (result.status !== "failure") {
      throw new Error("expected step timeout failure");
    }
    expect(result.failure).toMatchObject({
      code: "step_timeout",
      details: { stepId: "slow-sub-prompt", timeoutMs: 100 },
    });
  });

  it("aborts an in-flight adapter-backed subPrompt when the run is cancelled", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-sub-prompt-cancel-"));
    const runsRoot = join(cwd, "runs");
    const runName = "sub-prompt-cancel";
    const runDir = join(runsRoot, runName);
    const resultShape = jsonSchema<{ answer: string }>({
      type: "object",
      properties: { answer: { type: "string" } },
      required: ["answer"],
      additionalProperties: false,
    });
    let sawAbortedSignal = false;
    let adapterSettledOnAbort = false;

    const adapter: AgentAdapter<Record<string, never>, { answer: string }> = async (request) => {
      void requestCancellation(runDir, "cancel in-flight subPrompt");
      await new Promise<void>((_, reject) => {
        const signal = request.signal;
        if (signal?.aborted) {
          sawAbortedSignal = true;
          adapterSettledOnAbort = true;
          reject(new Error("adapter_cancelled"));
          return;
        }
        signal?.addEventListener(
          "abort",
          () => {
            sawAbortedSignal = true;
            adapterSettledOnAbort = true;
            reject(new Error("adapter_cancelled"));
          },
          { once: true },
        );
      });
    };

    const slowSubPrompt = step({ id: "cancel-sub-prompt" }).do(async () => {
      const ask = subPrompt<Record<string, never>, { readonly answer: string }>(
        "Wait for cancellation",
        {
          output: resultShape,
          adapter,
          agent: "helper",
        },
      );
      const answer = await ask({});
      return done({ final: answer.answer });
    });

    const workflow: Workflow<Record<string, never>, { final: string }> = {
      id: "sub-prompt-cancel-workflow",
      inputShape: {},
      outputShape: { final: "string" },
      agents: { helper: { size: "small" } },
      start() {
        return slowSubPrompt({});
      },
    };

    const result = await runWorkflow({
      workflow,
      input: {},
      runName,
      runsRoot,
      cwd,
    });

    expect(sawAbortedSignal).toBe(true);
    expect(adapterSettledOnAbort).toBe(true);
    expect(result.status).toBe("cancelled");
  });
});
