import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";
import {
  Document,
  document,
  done,
  type Event,
  state,
  step,
  type Workflow,
} from "../../../../api/authoring.js";
import { parseTrailStepConfig, runWorkflow } from "../../../../index.js";

function isBranchStateEvent(event: Event): boolean {
  return event.type === "branch.created" || event.type === "branch.statusChanged";
}

function withoutBranchStateEvents(events: readonly Event[]): readonly Event[] {
  return events.filter((event) => !isBranchStateEvent(event));
}

describe("runWorkflow", () => {
  it("branches to the next continuation step based on validated output", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-runtime-"));

    const workflow: Workflow<{ shouldReview: boolean }, { destination: string }> = {
      id: "branching-workflow",
      inputShape: { shouldReview: "boolean" },
      outputShape: { destination: "string" },
      start(input) {
        return step({ id: "implementation" }).do((stepInput) => {
          const output = {
            destination: stepInput.shouldReview ? "review" : "failure",
          };
          return step({
            id: output.destination,
          }).do((nextInput) => done({ destination: `${nextInput.destination}-complete` }))(output);
        })(input);
      },
    };

    const result = await runWorkflow({
      workflow,
      input: { shouldReview: true },
      runName: "branching-run",
      cwd,
    });

    expect(result.status).toBe("success");
    if (result.status !== "success") {
      throw new Error(result.failure.message);
    }

    expect(result.output).toEqual({ destination: "review-complete" });
    expect(withoutBranchStateEvents(result.events).map((event) => event.type)).toEqual([
      "workflow.started",
      "step.started",
      "step.completed",
      "step.started",
      "step.completed",
      "workflow.completed",
    ]);
    expect(withoutBranchStateEvents(result.events)[1]?.stepId).toBe("implementation");
    expect(withoutBranchStateEvents(result.events)[3]?.stepId).toBe("review");
  });

  it("keeps sequential continuation output compatible when no split occurs", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-sequential-compatible-"));

    const first = step({ id: "first-compatible" }).do((input: { value: number }) =>
      second({ value: input.value + 1 }),
    );
    const second = step({ id: "second-compatible" }).do((input: { value: number }) =>
      done({ value: input.value + 1 }),
    );

    const workflow: Workflow<{ value: number }, { value: number }> = {
      id: "sequential-compatible-workflow",
      start(input) {
        return first(input);
      },
    };

    const result = await runWorkflow({
      workflow,
      input: { value: 1 },
      runName: "sequential-compatible-run",
      cwd,
    });

    expect(result.status).toBe("success");
    if (result.status !== "success") {
      throw new Error(result.failure.message);
    }
    expect(result.output).toEqual({ value: 3 });
  });

  it("fails when a continuation step references an undeclared workflow agent role", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-runtime-"));

    const workflow: Workflow<{ path: string }, { approved: boolean }> = {
      id: "portable-review",
      agents: {
        reviewer: { description: "Reviews generated output.", size: "small" },
      },
      inputShape: { path: "string" },
      outputShape: { approved: "boolean" },
      start(input) {
        return step({
          id: "review",
        })
          .prompt(({ input }) => `Review ${input.path}.`, {
            output: { approved: "boolean" },
            agent: "missing-reviewer",
          })
          .do(done)(input);
      },
    };

    const result = await runWorkflow({
      workflow,
      input: { path: "README.md" },
      runName: "unknown-agent-role",
      cwd,
    });

    expect(result.status).toBe("failure");
    if (result.status !== "failure") {
      throw new Error("Expected workflow to fail for an unknown agent role.");
    }

    expect(result.failure).toMatchObject({
      code: "agent_role_unknown",
    });
    expect(result.failure.message).toContain("missing-reviewer");
    expect(result.failure.message).toContain("portable-review");
  });

  it("passes durable ambient state to orchestration step continuations", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-runtime-"));

    const rememberStep = step({ id: "remember" }).do(async (input: { value: number }) => {
      await state.set("count", { value: input.value });
      return recallStep(input);
    });

    const recallStep = step({ id: "recall" }).do(async () => {
      const stored = await state.get("count");
      return done(stored as { value: number });
    });

    const workflow: Workflow<{ value: number }, { value: number }> = {
      id: "stateful-workflow",
      inputShape: { value: "number" },
      outputShape: { value: "number" },
      start(input) {
        return rememberStep(input);
      },
    };

    const result = await runWorkflow({
      workflow,
      input: { value: 3 },
      runName: "durable-state",
      cwd,
    });

    expect(result.status).toBe("success");
    if (result.status !== "success") {
      throw new Error(result.failure.message);
    }

    expect(result.output).toEqual({ value: 3 });
    await expect(readFile(join(result.runDir, "state.json"), "utf8")).resolves.toBe(
      `${JSON.stringify({ count: { value: 3 } }, null, 2)}\n`,
    );
  });

  it("persists step events before the event sink observes a later event", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-runtime-"));
    let eventsAtFirstStepCompletion: readonly Event[] = [];

    const firstStep = step({ id: "first" }).do((input: { value: number }) =>
      secondStep({ value: input.value + 1 }),
    );

    const secondStep = step({ id: "second" }).do((input: { value: number }) =>
      done({ value: input.value + 1 }),
    );

    const workflow: Workflow<{ value: number }, { value: number }> = {
      id: "incremental-events",
      inputShape: { value: "number" },
      outputShape: { value: "number" },
      start(input) {
        return firstStep(input);
      },
    };

    const result = await runWorkflow({
      workflow,
      input: { value: 1 },
      runName: "incremental-events-run",
      cwd,
      eventSink: async (event) => {
        if (event.type !== "step.completed" || event.stepId !== "first") {
          return;
        }

        try {
          const contents = await readFile(
            join(cwd, ".trailstep", "runs", event.runId, "events.jsonl"),
            "utf8",
          );
          eventsAtFirstStepCompletion = contents
            .trim()
            .split("\n")
            .filter(Boolean)
            .map((line) => JSON.parse(line) as Event);
        } catch {
          eventsAtFirstStepCompletion = [];
        }
      },
    });

    expect(result.status).toBe("success");
    const lifecycleEvents = withoutBranchStateEvents(eventsAtFirstStepCompletion);
    expect(lifecycleEvents.map((event) => event.type)).toEqual([
      "workflow.started",
      "step.started",
      "step.completed",
    ]);
    expect(lifecycleEvents[2]?.stepId).toBe("first");
  });

  it("appends workflow.failed through the same emit path", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-runtime-"));
    let eventsAtWorkflowFailure: readonly Event[] = [];

    const workflow: Workflow<{ value: number }, { value: number }> = {
      id: "failed-incremental-events",
      inputShape: { value: "number" },
      outputShape: { value: "number" },
      start(input) {
        return step({ id: "explode" }).do(() => {
          throw new Error("boom");
        })(input);
      },
    };

    const result = await runWorkflow({
      workflow,
      input: { value: 1 },
      runName: "failed-incremental-events-run",
      cwd,
      eventSink: async (event) => {
        if (event.type !== "workflow.failed") {
          return;
        }

        try {
          const contents = await readFile(
            join(cwd, ".trailstep", "runs", event.runId, "events.jsonl"),
            "utf8",
          );
          eventsAtWorkflowFailure = contents
            .trim()
            .split("\n")
            .filter(Boolean)
            .map((line) => JSON.parse(line) as Event);
        } catch {
          eventsAtWorkflowFailure = [];
        }
      },
    });

    expect(result.status).toBe("failure");
    expect(withoutBranchStateEvents(eventsAtWorkflowFailure).map((event) => event.type)).toEqual([
      "workflow.started",
      "step.started",
      "step.failed",
      "workflow.failed",
    ]);
  });

  it("runs a continuation workflow from start through a code step to done", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-runtime-"));

    const workflow: Workflow<{ value: number }, { value: number }> = {
      id: "math-workflow",
      inputShape: { value: "number" },
      outputShape: { value: "number" },
      start(input) {
        return step({ id: "increment" }).do((stepInput: { value: number }) =>
          done({ value: (stepInput.value + 1) * 2 }),
        )(input);
      },
    };

    const result = await runWorkflow({
      workflow,
      input: { value: 2 },
      runName: "my-run",
      cwd,
    });

    expect(result.status).toBe("success");
    if (result.status !== "success") {
      throw new Error(result.failure.message);
    }

    expect(result.output).toEqual({ value: 6 });
    expect(result.runId).toBe("my-run");
    expect(result.runDir).toBe(join(cwd, ".trailstep", "runs", "my-run"));
    expect(withoutBranchStateEvents(result.events).map((event) => event.type)).toEqual([
      "workflow.started",
      "step.started",
      "step.completed",
      "workflow.completed",
    ]);
    expect(result.events.every(hasV0Envelope)).toBe(true);

    const eventsJsonl = await readFile(join(result.runDir, "events.jsonl"), "utf8");
    const persistedEvents = eventsJsonl
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as Event);

    expect(withoutBranchStateEvents(persistedEvents).map((event) => event.type)).toEqual(
      withoutBranchStateEvents(result.events).map((event) => event.type),
    );
    expect(withoutBranchStateEvents(persistedEvents)[1]?.stepId).toBe("increment");
  });

  it("runs a prompt step whose output is Document, delivering a Document to .do(...)", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-runtime-document-"));

    const workflow: Workflow<{ topic: string }, { path: string; content: string }> = {
      id: "document-workflow",
      inputShape: { topic: "string" },
      outputShape: { path: "string", content: "string" },
      agents: { writer: { size: "medium" } },
      start(input) {
        return step({ id: "draft" })
          .prompt(({ input }) => `Draft notes about ${input.topic}.`, {
            output: Document,
            agent: "writer",
          })
          .do((doc) => done({ path: doc.path, content: doc.content }))(input);
      },
    };

    const result = await runWorkflow({
      workflow,
      input: { topic: "continuations" },
      runName: "document-run",
      cwd,
      trailstepConfig: parseTrailStepConfig({
        version: 1,
        customProviders: { worker: { binary: "worker-agent" } },
        agents: { medium: [{ provider: "worker" }] },
      }),
      workingAgentProcessRunner: async (request) => {
        await writeFile(
          request.outputFile,
          "# Draft\n\nFree-form prose about continuations, not JSON.",
          "utf8",
        );
        return { exitCode: 0 };
      },
    });

    expect(result.status).toBe("success");
    if (result.status !== "success") {
      throw new Error(result.failure.message);
    }

    const documentPath = join(result.runDir, "steps", "0001-draft", "document-1.md");
    expect(result.output).toEqual({
      path: documentPath,
      content: "# Draft\n\nFree-form prose about continuations, not JSON.",
    });

    await expect(readFile(documentPath, "utf8")).resolves.toBe(
      "# Draft\n\nFree-form prose about continuations, not JSON.",
    );
  });

  it("writes two document(...) calls in one code step to auto-numbered files in that step's directory", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-core-runtime-document-multi-"));

    const workflow: Workflow<{ topic: string }, { first: string; second: string }> = {
      id: "multi-document-workflow",
      inputShape: { topic: "string" },
      outputShape: { first: "string", second: "string" },
      start(input) {
        return step({ id: "draft" }).do(async ({ topic }) => {
          const firstDoc = await document(`# ${topic} part one`);
          const secondDoc = await document(`# ${topic} part two`);
          return done({ first: firstDoc.path, second: secondDoc.path });
        })(input);
      },
    };

    const result = await runWorkflow({
      workflow,
      input: { topic: "continuations" },
      runName: "multi-document-run",
      cwd,
    });

    expect(result.status).toBe("success");
    if (result.status !== "success") {
      throw new Error(result.failure.message);
    }

    const stepDir = join(result.runDir, "steps", "0001-draft");
    const firstPath = join(stepDir, "document-1.md");
    const secondPath = join(stepDir, "document-2.md");

    expect(result.output).toEqual({ first: firstPath, second: secondPath });
    await expect(readFile(firstPath, "utf8")).resolves.toBe("# continuations part one");
    await expect(readFile(secondPath, "utf8")).resolves.toBe("# continuations part two");
  });
});

function hasV0Envelope(event: Event): boolean {
  return (
    typeof event.id === "string" &&
    event.id.length > 0 &&
    typeof event.runId === "string" &&
    event.runId.length > 0 &&
    event.workflowId === "math-workflow" &&
    typeof event.timestamp === "string" &&
    event.schemaVersion === "v0" &&
    typeof event.payload === "object" &&
    event.payload !== null
  );
}
